// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import { PROJECTION_SCHEMA_VERSION } from "./projection-db.ts";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  AssetFileMirror,
  BotContextAssembler,
  BotvisProjectionsStore,
  PlaintextSecretError,
  ensureExternalDataDirLayout,
  formatAssembledContextPrompt,
  resolveExternalDataDir,
  type ProjectInstance,
  type BotMemoryEntry,
} from "./index.ts";

const FIXED_NOW = new Date("2026-12-05T10:00:00.000Z");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeProject(idVal: string, name: string, tags: string[] = []): ProjectInstance {
  return {
    id: idVal,
    rootGroupId: "rg_main",
    hostId: "local",
    name,
    realPath: `/tmp/${name}`,
    workspaceRoot: `/tmp/${name}`,
    gitCommonDir: null,
    remoteUrl: `https://github.com/acme/${name}.git`,
    defaultBranch: "main",
    scanFingerprint: `fp_${idVal}`,
    kind: tags.includes("backend") ? "backend" : "web",
    derivedTags: tags,
    userTags: [],
    aliases: [],
    logoRef: null,
    userLogoRef: null,
    status: "active",
    lastSeenAt: FIXED_NOW.toISOString(),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && NodeFS.existsSync(dir)) {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("@botvis/execution v3: Cross-Bot Shared Memory, OntologyStore & Graph-Assisted Context", () => {
  it("migrates v1 and v2 databases to v3, makes bot_id nullable, converts legacy bot-owned global rows to bot scope, and creates ontology tables", () => {
    const dir = makeTempDir("botvis-v3-mig-");
    const v2DbPath = NodePath.join(dir, "v2.db");
    const raw = new NodeSqlite.DatabaseSync(v2DbPath);
    raw.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations (version, applied_at) VALUES (1, '2026-01-01T00:00:00.000Z');
      INSERT INTO schema_migrations (version, applied_at) VALUES (2, '2026-06-01T00:00:00.000Z');
      CREATE TABLE bot_memories (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        scope TEXT NOT NULL CHECK (scope IN ('bot', 'global', 'project', 'task', 'conversation')),
        project_id TEXT,
        task_id TEXT,
        conversation_id TEXT,
        category TEXT NOT NULL DEFAULT 'fact',
        recall_mode TEXT NOT NULL DEFAULT 'on_demand',
        summary TEXT,
        source_ref TEXT NOT NULL,
        content_ref TEXT NOT NULL,
        content TEXT,
        created_by TEXT NOT NULL DEFAULT 'system',
        user_locked INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        supersedes_memory_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO bot_memories (id, bot_id, scope, source_ref, content_ref, content, created_at, updated_at)
      VALUES ('mem_legacy_v2', 'bot_a', 'global', 'manual', 'inline:legacy', 'Legacy bot-scoped global', '2026-06-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z');
    `);
    raw.close();

    const store = new BotvisProjectionsStore({
      dbPath: v2DbPath,
      backupsDir: NodePath.join(dir, "backups"),
      now: () => FIXED_NOW,
    });
    expect(store.database.getSchemaVersion()).toBe(PROJECTION_SCHEMA_VERSION);

    // Legacy bot-owned 'global' row is now 'bot' scope and keeps bot_a ownership
    const migrated = store.governance.getBotMemory("mem_legacy_v2");
    expect(migrated?.scope).toBe("bot");
    expect(migrated?.botId).toBe("bot_a");
    expect(migrated?.ownerId).toBe("local");
    expect(migrated?.sourceBotId).toBe("bot_a");
    expect(migrated?.recallMode).toBe("on_demand");

    // True global memory can now be saved with bot_id = NULL
    const trueGlobal = store.governance.saveBotMemory({
      scope: "global",
      sourceBotId: "bot_a",
      sourceRef: "manual",
      contentRef: "inline:g1",
      content: "Always write concise Chinese summaries",
      category: "preference",
      createdBy: "user",
    });
    expect(trueGlobal.botId).toBeNull();
    expect(trueGlobal.sourceBotId).toBe("bot_a");
    expect(trueGlobal.scope).toBe("global");

    // Ontology tables are ready
    const ent = store.ontology.upsertEntity({
      kind: "concept",
      name: "Release Gate",
      summary: "Pre-release checklist",
    });
    expect(store.ontology.getEntity(ent.id)?.name).toBe("Release Gate");
    store.close();
  });

  it("shares global & project memories across bots, respects inheritGlobalMemory/shareProjectMemory opt-outs, and mirrors global memories safely", () => {
    const dir = makeTempDir("botvis-shared-mem-");
    const layout = ensureExternalDataDirLayout(resolveExternalDataDir({ cliDataDir: dir }));
    const store = new BotvisProjectionsStore({ dbPath: layout.stateDbPath, now: () => FIXED_NOW });

    const botA = store.saveBot({
      id: "bot_a",
      name: "AlphaBot",
      enabled: true,
    });
    const botB = store.saveBot({
      id: "bot_b",
      name: "BetaBot",
      enabled: true,
    });
    const botIsolated = store.saveBot({
      id: "bot_isolated",
      name: "IsolatedBot",
      enabled: true,
      memoryPolicy: {
        autoRecordRoutineFacts: true,
        confirmOnConflictUpdate: true,
        confirmOnForget: true,
        confirmOnCrossProjectPromote: true,
        inheritGlobalMemory: false,
        shareProjectMemory: false,
      },
    });
    expect(store.getBot("bot_isolated")?.memoryPolicy?.inheritGlobalMemory).toBe(false);
    expect(store.getBot("bot_isolated")?.memoryPolicy?.shareProjectMemory).toBe(false);

    // Reject untrusted & plaintext secrets in global memory
    expect(() =>
      store.governance.saveBotMemory({
        scope: "global",
        sourceRef: "webhook",
        contentRef: "inline:bad",
        content: "Untrusted rule",
        untrustedInput: true,
      }),
    ).toThrow(/untrusted/i);
    expect(() =>
      store.governance.saveBotMemory({
        scope: "global",
        sourceRef: "manual",
        contentRef: "inline:sec",
        content: "Use token sk-ant-api03-1234567890abcdefghijklmnop",
      }),
    ).toThrow(PlaintextSecretError);

    // Save global memory + cross-bot project memory authored by Bot A + private Bot A memory
    const globalMem = store.governance.saveBotMemory({
      scope: "global",
      botId: botA.id,
      sourceRef: "manual",
      contentRef: "inline:g_shared",
      content: "Prefer TypeScript strict mode across all repos",
      category: "preference",
      createdBy: "user",
    });
    expect(globalMem.botId).toBeNull();
    expect(globalMem.sourceBotId).toBe(botA.id);

    const projMemByA = store.governance.saveBotMemory({
      scope: "project",
      botId: botA.id,
      projectId: "proj_api",
      sourceRef: "chat:a",
      contentRef: "inline:p_api",
      content: "API server listens on port 4000 and requires Redis",
      category: "fact",
    });

    store.governance.saveBotMemory({
      scope: "bot",
      botId: botA.id,
      sourceRef: "manual",
      contentRef: "inline:bot_a_only",
      content: "AlphaBot private tone preference",
    });

    // Cross-bot listing for Bot B sees global + shared project memory, not Bot A's private bot memory
    const allForBotB = store.governance.listBotMemories({
      botId: botB.id,
      includeAll: true,
      includeGlobal: true,
      sharedProject: true,
      status: "active",
    });
    expect(allForBotB.map((m) => m.id)).toEqual(
      expect.arrayContaining([globalMem.id, projMemByA.id]),
    );
    expect(allForBotB.some((m) => m.contentRef === "inline:bot_a_only")).toBe(false);

    // Project scope sharing: Bot B sees Bot A's project memory when sharedProject !== false
    expect(
      store.governance
        .listBotMemories({ botId: botB.id, scope: "project", projectId: "proj_api" })
        .map((m) => m.id),
    ).toEqual([projMemByA.id]);
    expect(
      store.governance.listBotMemories({
        botId: botB.id,
        scope: "project",
        projectId: "proj_api",
        sharedProject: false,
      }),
    ).toHaveLength(0);

    // BotContextAssembler honors inheritGlobalMemory & shareProjectMemory
    const assembler = new BotContextAssembler(store.governance, store.ontology);
    const idle = assembler.assemble({ bot: botB, projectId: "proj_api", userMessage: "Hello" });
    expect(idle.globalMemories).toEqual([]);
    expect(idle.projectMemories).toEqual([]);
    const ctxB = assembler.assemble({
      bot: botB,
      projectId: "proj_api",
      userMessage: "Check Redis in TypeScript",
    });
    expect(ctxB.globalMemories.map((m) => m.id)).toEqual([globalMem.id]);
    expect(ctxB.projectMemories.map((m) => m.id)).toEqual([projMemByA.id]);

    const ctxIsolated = assembler.assemble({
      bot: botIsolated,
      projectId: "proj_api",
      userMessage: "Check Redis in TypeScript",
    });
    expect(ctxIsolated.globalMemories).toHaveLength(0);
    expect(ctxIsolated.projectMemories).toHaveLength(0);

    // AssetFileMirror writes, reads, and removes global memory (botId: null) under global/
    const mirror = new AssetFileMirror(layout);
    const mdPath = mirror.writeMemory(globalMem);
    expect(mdPath).toContain(`${NodePath.sep}global${NodePath.sep}`);
    expect(mirror.readAllMirroredAssets().memories.map((m) => m.id)).toContain(globalMem.id);
    mirror.removeMemory(null, globalMem.id);
    expect(mirror.readAllMirroredAssets().memories.map((m) => m.id)).not.toContain(globalMem.id);

    store.close();
  });

  it("promotes memories directly or via proposal and resolves global & project MemoryProposals", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });

    const projMem = store.governance.saveBotMemory({
      botId: "bot_1",
      scope: "project",
      projectId: "proj_1",
      sourceRef: "chat:1",
      contentRef: "inline:pm_promote",
      content: "Never commit .env files to git",
      recallMode: "always",
      category: "constraint",
    });

    // Direct promote to global
    const directGlobal = store.governance.promoteBotMemory(projMem.id, {
      targetScope: "global",
      actor: "user",
    });
    expect(directGlobal.proposal).toBeNull();
    expect(directGlobal.memory?.scope).toBe("global");
    expect(directGlobal.memory?.botId).toBeNull();
    expect(directGlobal.memory?.sourceBotId).toBe("bot_1");
    expect(directGlobal.memory?.recallMode).toBe("always");
    expect(directGlobal.memory?.supersedesMemoryId).toBe(projMem.id);

    // Proposal-gated promote to project
    const botMem = store.governance.saveBotMemory({
      botId: "bot_1",
      scope: "bot",
      sourceRef: "chat:2",
      contentRef: "inline:bm_promote",
      content: "Run database migrations before deploying API",
      recallMode: "on_demand",
      category: "lesson",
    });
    const propPromote = store.governance.promoteBotMemory(botMem.id, {
      targetScope: "project",
      targetProjectId: "proj_api",
      createProposal: true,
      reason: "Relevant to all bots working on proj_api",
    });
    expect(propPromote.memory).toBeNull();
    expect(propPromote.proposal?.action).toBe("promote_memory");
    expect(propPromote.proposal?.targetScope).toBe("project");

    const resolvedProjectPromote = store.governance.resolveMemoryProposal(
      propPromote.proposal!.id,
      {
        decision: "accept",
      },
    );
    expect(resolvedProjectPromote.memory?.scope).toBe("project");
    expect(resolvedProjectPromote.memory?.projectId).toBe("proj_api");
    expect(resolvedProjectPromote.memory?.sourceBotId).toBe("bot_1");
    expect(resolvedProjectPromote.memory?.recallMode).toBe("on_demand");

    // Global add proposal -> accepting creates global memory with botId: null
    const globalAddProp = store.governance.createMemoryProposal({
      botId: "bot_2",
      action: "add",
      targetScope: "global",
      sourceRef: "thread:123:message:4",
      proposedContent: "Respond in concise bullet points by default",
      category: "preference",
      reason: "Explicit user request for all bots",
    });
    expect(
      store.governance
        .listMemoryProposals({ status: "pending", targetScope: "global" })
        .map((p) => p.id),
    ).toEqual([globalAddProp.id]);

    const resolvedGlobalAdd = store.governance.resolveMemoryProposal(globalAddProp.id, {
      decision: "accept",
    });
    expect(resolvedGlobalAdd.memory?.scope).toBe("global");
    expect(resolvedGlobalAdd.memory?.botId).toBeNull();
    expect(resolvedGlobalAdd.memory?.sourceBotId).toBe("bot_2");
    const replay = store.governance.createMemoryProposal({
      botId: "bot_2",
      action: "add",
      targetScope: "global",
      sourceRef: "thread:123:message:4",
      proposedContent: "Follow-up after retry",
    });
    expect(replay).toEqual(resolvedGlobalAdd.proposal);

    // Global update proposal -> supersedes previous global memory and keeps botId: null
    const globalUpdateProp = store.governance.createMemoryProposal({
      botId: "bot_3",
      action: "update",
      targetScope: "global",
      targetMemoryId: resolvedGlobalAdd.memory!.id,
      proposedContent: "Respond in structured markdown tables when comparing options",
      category: "preference",
      reason: "Updated user preference",
    });
    const resolvedGlobalUpdate = store.governance.resolveMemoryProposal(globalUpdateProp.id, {
      decision: "accept",
    });
    expect(resolvedGlobalUpdate.memory?.scope).toBe("global");
    expect(resolvedGlobalUpdate.memory?.botId).toBeNull();
    expect(resolvedGlobalUpdate.memory?.sourceBotId).toBe("bot_3");
    expect(store.governance.getBotMemory(resolvedGlobalAdd.memory!.id)?.status).toBe("superseded");

    // Edited proposal resolution can change category, scope, and targetProjectId
    const editableBotProp = store.governance.createMemoryProposal({
      botId: "bot_1",
      action: "add",
      targetScope: "bot",
      proposedContent: "Use 756x1644 full-height mobile frame for vertical App demos",
      proposedSummary: "Vertical App demo frame",
      category: "preference",
      reason: "Suggested from video review",
    });
    const resolvedEdited = store.governance.resolveMemoryProposal(editableBotProp.id, {
      decision: "edit",
      editedContent: "Always use 756x1644 Hero frame for vertical App demos",
      editedSummary: "Vertical App Hero frame",
      editedCategory: "constraint",
      editedTargetScope: "project",
      editedTargetProjectId: "proj_api",
    });
    expect(resolvedEdited.proposal.status).toBe("edited");
    expect(resolvedEdited.proposal.category).toBe("constraint");
    expect(resolvedEdited.proposal.targetScope).toBe("project");
    expect(resolvedEdited.proposal.targetProjectId).toBe("proj_api");
    expect(resolvedEdited.memory?.category).toBe("constraint");
    expect(resolvedEdited.memory?.scope).toBe("project");
    expect(resolvedEdited.memory?.projectId).toBe("proj_api");

    // Rejects switching a bot-less proposal to bot scope
    const projectOnlyProp = store.governance.createMemoryProposal({
      botId: "global",
      action: "add",
      targetScope: "project",
      targetProjectId: "proj_api",
      proposedContent: "Keep API docs synced",
      category: "fact",
    });
    expect(() =>
      store.governance.resolveMemoryProposal(projectOnlyProp.id, {
        decision: "edit",
        editedTargetScope: "bot",
      }),
    ).toThrow(/without a target Bot/);

    store.close();
  });

  it("downgrades and unlocks a locked constraint memory via diagnostic update proposal and enforces cooldowns", () => {
    let clockMs = Date.parse("2026-12-25T08:00:00.000Z");
    const store = new BotvisProjectionsStore({ now: () => new Date(clockMs) });
    store.saveProject(makeProject("proj_ui", "botvis", ["web"]));

    const lockedConstraint = store.governance.saveBotMemory({
      botId: null,
      scope: "project",
      projectId: "proj_ui",
      category: "constraint",
      userLocked: true,
      recallMode: "always",
      summary: "UI 改动必须截图",
      sourceRef: "user:test",
      contentRef: "inline:locked-ui-mem",
      content: "涉及到 UI 改动时，交付前必须截图并展示给用户看最终效果。",
    });
    expect(lockedConstraint.userLocked).toBe(true);
    expect(lockedConstraint.recallMode).toBe("always");

    const proposal = store.governance.createMemoryProposal({
      botId: "global",
      action: "update",
      targetScope: "project",
      targetProjectId: "proj_ui",
      targetMemoryId: lockedConstraint.id,
      proposedContent: "仅在涉及视觉 UI 调整或用户明确要求时截 1 张最终效果图。",
      proposedSummary: "按需截 UI 最终效果图",
      proposedRecallMode: "on_demand",
      category: "preference",
      reason: "Detected unrequested screenshot runs.",
      diagnostic: {
        kind: "session_anomaly",
        threadId: "thread-1",
        runId: "run-1",
        durationMs: 12 * 60_000,
        toolCallCount: 64,
        firstAssistantTextDelayMs: 9 * 60_000,
        heavyActivities: ["browser_screenshot"],
        signals: ["long_duration", "high_tool_count", "heavy_unrequested_activity"],
        originalContent: lockedConstraint.content ?? "",
        originalRecallMode: "always",
        suggestionKind: "downgrade_recall",
      },
    });

    // Pending proposal blocks duplicate alerts.
    expect(store.governance.hasRecentDiagnosticProposalForMemory(lockedConstraint.id)).toBe(true);
    expect(proposal.proposedRecallMode).toBe("on_demand");
    expect(proposal.diagnostic?.toolCallCount).toBe(64);

    // Accepting clears userLocked so on_demand takes effect.
    const resolved = store.governance.resolveMemoryProposal(proposal.id, {
      decision: "accept",
    });
    expect(resolved.proposal.status).toBe("accepted");
    expect(resolved.memory?.recallMode).toBe("on_demand");
    expect(resolved.memory?.userLocked).toBe(false);

    // Recently resolved proposal stays in 7-day cooldown, then expires after 7 days.
    expect(store.governance.hasRecentDiagnosticProposalForMemory(lockedConstraint.id)).toBe(true);
    clockMs += 8 * 24 * 60 * 60 * 1000;
    expect(store.governance.hasRecentDiagnosticProposalForMemory(lockedConstraint.id)).toBe(false);

    // Rejected diagnostic proposal enforces a 30-day cooldown.
    const secondProp = store.governance.createMemoryProposal({
      botId: "global",
      action: "update",
      targetScope: "project",
      targetProjectId: "proj_ui",
      targetMemoryId: resolved.memory!.id,
      proposedContent: "Updated proposal",
      proposedRecallMode: "on_demand",
      diagnostic: {
        kind: "session_anomaly",
        threadId: "thread-2",
        runId: "run-2",
        durationMs: 10 * 60_000,
        toolCallCount: 50,
        heavyActivities: ["browser_screenshot"],
        signals: ["long_duration"],
        originalContent: resolved.memory?.content ?? "",
        originalRecallMode: "always",
        suggestionKind: "downgrade_recall",
      },
    });
    store.governance.resolveMemoryProposal(secondProp.id, { decision: "reject" });
    clockMs += 15 * 24 * 60 * 60 * 1000;
    expect(store.governance.hasRecentDiagnosticProposalForMemory(resolved.memory!.id)).toBe(true);
    clockMs += 20 * 24 * 60 * 60 * 1000;
    expect(store.governance.hasRecentDiagnosticProposalForMemory(resolved.memory!.id)).toBe(false);

    store.close();
  });

  it("manages OntologyStore CRUD, deduplication, native sync, session decisions, 1-hop/2-hop traversal, and graph-assisted BotContextAssembler", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });

    const projWeb = store.saveProject(makeProject("proj_web", "storefront-web", ["web"]));
    const projApi = store.saveProject(makeProject("proj_api", "checkout-api", ["backend"]));
    const bot = store.saveBot({
      id: "bot_dev",
      name: "DevBot",
      enabled: true,
      instructions: "Help ship storefront features safely",
      projectScope: { mode: "explicit", projectIds: [projWeb.id, projApi.id] },
    });
    const conv1 = store.inbox.createConversation({
      id: "conv_1",
      botId: bot.id,
      title: "Checkout Auth Design",
      scope: "project",
      projectId: projWeb.id,
    });
    const conv2 = store.inbox.createConversation({
      id: "conv_2",
      botId: bot.id,
      title: "Checkout Rollout Follow-up",
      scope: "project",
      projectId: projWeb.id,
    });

    // Native entity sync creates project, bot, conversation nodes + discusses/manages edges
    const synced = store.ontology.syncNativeEntities({
      projects: [projWeb, projApi],
      bots: [bot],
      conversations: [conv1, conv2],
    });
    expect(synced.entitiesSynced).toBe(5);
    expect(synced.relationsSynced).toBeGreaterThanOrEqual(4);

    const webEnt = store.ontology.getEntityByRef("project", projWeb.id)!;
    const apiEnt = store.ontology.getEntityByRef("project", projApi.id)!;
    expect(webEnt.name).toBe("storefront-web");
    expect(apiEnt.name).toBe("checkout-api");

    // Deduplication by name & manual origin preservation
    const env1 = store.ontology.upsertEntity({
      kind: "environment",
      name: "CNB Registry",
      summary: "Production image registry",
      origin: "manual",
      dedupeByName: true,
    });
    const envDup = store.ontology.upsertEntity({
      kind: "environment",
      name: "cnb registry",
      summary: "",
      origin: "discovered",
      dedupeByName: true,
    });
    expect(envDup.id).toBe(env1.id);
    expect(envDup.origin).toBe("manual");
    expect(envDup.summary).toBe("Production image registry");

    // Relations & self-loop guard
    expect(() =>
      store.ontology.upsertRelation({
        sourceEntityId: webEnt.id,
        targetEntityId: webEnt.id,
        relationType: "depends_on",
      }),
    ).toThrow(/itself/i);

    const relApi = store.ontology.upsertRelation({
      sourceEntityId: webEnt.id,
      targetEntityId: apiEnt.id,
      relationType: "consumes_api",
      label: "calls REST checkout endpoints",
    });
    // Upserting same triple updates in place without duplicating
    const relApiUpdated = store.ontology.upsertRelation({
      sourceEntityId: webEnt.id,
      targetEntityId: apiEnt.id,
      relationType: "consumes_api",
      label: "calls v2 checkout API",
      confidence: 0.95,
    });
    expect(relApiUpdated.id).toBe(relApi.id);
    expect(relApiUpdated.label).toBe("calls v2 checkout API");

    store.ontology.upsertRelation({
      sourceEntityId: webEnt.id,
      targetEntityId: env1.id,
      relationType: "deploys_to",
      label: "deploys container via CNB",
    });

    // Save project memory on related API project & link an environment memory
    const apiMem = store.governance.saveBotMemory({
      botId: "bot_other",
      scope: "project",
      projectId: projApi.id,
      sourceRef: "chat:api",
      contentRef: "inline:api_v2",
      content: "Checkout API v2 requires Idempotency-Key header on POST /orders",
      category: "constraint",
    });
    const envMem = store.governance.saveBotMemory({
      scope: "global",
      sourceRef: "manual",
      contentRef: "inline:env_cnb",
      content: "Use CNB registry images for production deploys",
      category: "fact",
      linkedEntityIds: [env1.id],
    });
    expect(envMem.linkedEntityIds).toEqual([env1.id]);

    // Record architectural decision in conv_1 and link conv_2 --continues--> conv_1
    const decRes = store.ontology.recordSessionDecision({
      conversationId: conv1.id,
      botId: bot.id,
      projectId: projWeb.id,
      title: "Use OAuth PKCE for storefront checkout",
      summary: "Adopted PKCE flow to avoid exposing client secrets in browser",
    });
    expect(decRes.decisionEntity.kind).toBe("decision");
    store.ontology.linkSessions({
      sourceConversationId: conv2.id,
      targetConversationId: conv1.id,
      relationType: "continues",
    });

    // Entity detail & Graph snapshot
    const webDetail = store.ontology.getEntityDetail(webEnt.id);
    expect(webDetail?.outgoingRelations.some((r) => r.targetEntity?.id === apiEnt.id)).toBe(true);
    expect(webDetail?.linkedSessions.map((s) => s.refId)).toEqual(
      expect.arrayContaining([conv1.id, conv2.id]),
    );

    const snapshot = store.ontology.getGraphSnapshot();
    expect(snapshot.stats.entityCount).toBe(7); // 2 projects, 1 bot, 2 convs, 1 env, 1 decision
    expect(snapshot.stats.globalMemoryCount).toBe(1);
    expect(snapshot.stats.sharedProjectMemoryCount).toBe(1);
    expect(snapshot.stats.linkedMemoryCount).toBe(1);

    // 1-hop & 2-hop traversal
    const hop1 = store.ontology.findRelatedEntities([webEnt.id], 1);
    expect(hop1.map((r) => r.entity.id)).toEqual(expect.arrayContaining([apiEnt.id, env1.id]));

    // BotContextAssembler graph retrieval for conv_2 on proj_web
    const assembler = new BotContextAssembler(store.governance, store.ontology);
    const ctx = assembler.assemble({
      bot,
      projectId: projWeb.id,
      conversationId: conv2.id,
      userMessage: "Continue checkout rollout and verify CNB Registry deploy",
    });
    expect(
      ctx.relatedProjectMemories.some(
        (m) => m.id === apiMem.id && m.viaRelation === "consumes_api",
      ),
    ).toBe(true);
    expect(ctx.ontologyHighlights.some((h) => h.entityId === apiEnt.id)).toBe(true);
    expect(ctx.ontologyHighlights.some((h) => h.entityId === env1.id)).toBe(true);
    expect(ctx.ontologyHighlights.some((h) => h.entityId === decRes.decisionEntity.id)).toBe(true);
    expect(ctx.renderedContextPrompt).toBeDefined();
    expect(ctx.renderedContextPrompt).toContain("Idempotency-Key");
    expect(ctx.renderedContextPrompt).toContain("Use OAuth PKCE for storefront checkout");

    // Truncation test for formatAssembledContextPrompt
    const truncated = formatAssembledContextPrompt(ctx, { maxChars: 220 });
    expect(truncated.length).toBeLessThanOrEqual(220);
    expect(truncated.endsWith("...[truncated]")).toBe(true);

    const privateMemory = store.governance.saveBotMemory({
      botId: "someone-else",
      scope: "bot",
      category: "preference",
      sourceRef: "manual",
      contentRef: "inline:other",
      content: "Private registry credentials policy",
      linkedEntityIds: [env1.id],
    });
    const linked = assembler.assemble({
      bot,
      projectId: projWeb.id,
      userMessage: "Check CNB Registry",
    });
    expect(linked.relatedProjectMemories.map((m) => m.id)).not.toContain(privateMemory.id);
    const idle = assembler.assemble({ bot, projectId: projWeb.id, userMessage: "你好" });
    expect(idle.renderedContextPrompt ?? "").not.toContain("Idempotency-Key");
    expect(idle.renderedContextPrompt ?? "").not.toContain("OAuth PKCE");

    const denied = assembler.assemble({
      bot,
      projectId: projApi.id,
      userMessage: "checkout-api Idempotency-Key",
      allowedProjectIds: new Set([projWeb.id]),
    });
    expect(denied.projectMemories).toHaveLength(0);
    expect(denied.relatedProjectMemories).toHaveLength(0);
    expect(denied.ontologyHighlights.some((h) => h.entityId === apiEnt.id)).toBe(false);
    const linkedOnly = store.governance.saveBotMemory({
      scope: "bot",
      botId: bot.id,
      content: "Signing scheme Ed25519",
      topics: ["流水线/签名"],
      sourceRef: "manual",
      contentRef: "inline:signing",
      linkedEntityIds: [env1.id],
    });
    expect(assembler.search({ bot, userMessage: "CNB Registry" }).map((m) => m.id)).toContain(
      linkedOnly.id,
    );
    expect(assembler.search({ bot, userMessage: "CNB Registry", includeMemories: false })).toEqual(
      [],
    );

    // No word in this question overlaps either the entry or its topic.
    const deploy = { bot, projectId: projWeb.id, userMessage: "帮我上线" };
    const linkedRecall = assembler.assembleForTurn(deploy);
    expect(linkedRecall.dynamicText).toContain("Signing scheme Ed25519");
    expect(linkedRecall.dynamicText).toContain("流水线/签名");
    expect(
      linkedRecall.context.botMemories.find((m) => m.id === linkedOnly.id)?.recallReason,
    ).toContain("deploys_to");
    const helloTurn = assembler.assembleForTurn({ ...deploy, userMessage: "你好" });
    expect(helloTurn.context.botMemories.some((m) => m.id === linkedOnly.id)).toBe(false);
    expect(helloTurn.dynamicText).not.toContain("[Relevant memories ·");
    const loginTurn = assembler.assembleForTurn({ ...deploy, userMessage: "修改登录逻辑" });
    expect(loginTurn.context.botMemories.some((m) => m.id === linkedOnly.id)).toBe(false);
    expect(loginTurn.dynamicText).not.toContain("Ed25519");
    const unrelated = store.governance.saveBotMemory({
      scope: "project",
      projectId: projWeb.id,
      content: "Stationery inventory",
      contentRef: "inline:stationery",
      sourceRef: "manual",
    });
    const publishing = store.governance.saveBotMemory({
      scope: "global",
      content: "全平台视频发布降频规范，用户指令，晚间发布",
      topics: ["Publishing"],
      linkedEntityIds: [webEnt.id],
      contentRef: "inline:posting",
      sourceRef: "manual",
    });
    const continuation = assembler.assembleForTurn({
      ...deploy,
      userMessage: "如果对话聊了很多轮，用户就简单回答继续",
    });
    expect(continuation.dynamicText).not.toContain(publishing.id);
    expect(assembler.search({ bot, userMessage: "用户" }).map((m) => m.id)).toContain(
      publishing.id,
    );
    expect(
      assembler.assembleForTurn({ ...deploy, userMessage: "视频发布频率" }).dynamicText,
    ).toContain(publishing.id);
    const webMentionTurn = assembler.assembleForTurn({
      ...deploy,
      userMessage: `@${webEnt.name} 修改登录逻辑`,
    });
    expect(webMentionTurn.context.projectMemories.some((m) => m.id === unrelated.id)).toBe(false);
    expect(webMentionTurn.dynamicText).not.toContain(unrelated.id);
    expect(webMentionTurn.dynamicText).not.toContain(publishing.id);
    expect(assembler.assembleForTurn({ ...deploy, includeMemories: false }).dynamicText).toBe("");
    const disallowedTurn = assembler.assembleForTurn({
      ...deploy,
      allowedProjectIds: new Set(),
    });
    expect(disallowedTurn.context.botMemories.some((m) => m.id === linkedOnly.id)).toBe(false);
    expect(disallowedTurn.dynamicText).not.toContain("Ed25519");
    // Delete entity cascades relations & memory links
    expect(store.ontology.deleteEntity(env1.id)).toBe(true);
    expect(store.ontology.listMemoryEntityLinks({ entityId: env1.id })).toHaveLength(0);
    expect(store.ontology.listRelations({ entityId: env1.id })).toHaveLength(0);
    const afterDelete = assembler.assembleForTurn(deploy);
    expect(afterDelete.context.botMemories.some((m) => m.id === linkedOnly.id)).toBe(false);
    expect(afterDelete.dynamicText).not.toContain("Ed25519");
    expect(
      assembler.assembleForTurn({ ...deploy, userMessage: "流水线/签名" }).dynamicText,
    ).toContain("Ed25519");

    store.close();
  });

  it("applies current project access to old tasks, conversations and other Bots' decisions", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    try {
      const bot = store.saveBot({
        id: "owner",
        name: "Ops",
        enabled: true,
        memoryPolicy: {
          autoRecordRoutineFacts: true,
          confirmOnConflictUpdate: true,
          confirmOnForget: true,
          confirmOnCrossProjectPromote: true,
          shareProjectMemory: false,
        },
      });
      const assembler = new BotContextAssembler(store.governance, store.ontology);
      const conversation = store.inbox.createConversation({ botId: bot.id, title: "Maintenance" });
      const input = {
        bot,
        projectId: "current",
        conversationId: conversation.id,
        taskId: "task",
        allowedProjectIds: new Set(["current"]),
        userMessage: "Other decision",
      };
      const notes = (["conversation", "task"] as const).map((scope) =>
        store.governance.saveBotMemory({
          botId: bot.id,
          scope,
          taskId: "task",
          conversationId: conversation.id,
          projectId: "previous",
          category: "constraint",
          content: "Old rule " + scope,
          sourceRef: "old",
          contentRef: "inline:old",
        }),
      );
      const other = store.inbox.createConversation({ botId: "elsewhere", title: "Other" });
      store.ontology.recordSessionDecision({
        conversationId: other.id,
        botId: "elsewhere",
        projectId: "current",
        title: "Other decision",
        summary: "Personal details",
      });
      const turn = assembler.assembleForTurn(input);
      expect.soft(turn.stableText).not.toContain("Old rule");
      expect.soft(turn.dynamicText).not.toContain("Personal details");
      for (const note of notes)
        expect(assembler.lookup(input, { kind: "read", id: note.id }).items).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("uses live decision links when a replacement inherits a superseded memory's bindings", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    try {
      const bot = store.saveBot({ id: "ops", name: "Ops", enabled: true });
      const conversation = store.inbox.createConversation({ botId: bot.id, title: "Planning" });
      const base = {
        botId: bot.id,
        scope: "bot" as const,
        sourceRef: "manual",
        contentRef: "inline:note",
      };
      const first = store.governance.saveBotMemory({ ...base, content: "First version" });
      const { decisionEntity } = store.ontology.recordSessionDecision({
        botId: bot.id,
        conversationId: conversation.id,
        title: "Decision",
        summary: "Plan",
        memoryId: first.id,
      });
      const assembler = new BotContextAssembler(store.governance, store.ontology);
      const read = () =>
        assembler.lookup({ bot }, { kind: "related", entityId: decisionEntity.id }).items;
      expect(read()).toMatchObject([{ id: first.id }]);
      const second = store.governance.saveBotMemory({
        ...base,
        content: "New version",
        supersedesMemoryId: first.id,
        linkedEntityIds: [decisionEntity.id],
      });
      store.governance.updateBotMemory(first.id, { status: "superseded" });
      expect(read()).toMatchObject([{ id: second.id }]);
      store.ontology.unlinkMemoryFromEntity(second.id, decisionEntity.id);
      expect(read()).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("keeps locked rules intact and only cites matching summaries within the recall budget", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    try {
      const bot = store.saveBot({ id: "recall", name: "Ops", enabled: true });
      const save = (
        content: string,
        options: Partial<Pick<BotMemoryEntry, "category" | "recallMode" | "userLocked">> = {},
      ) =>
        store.governance.saveBotMemory({
          botId: bot.id,
          scope: "bot",
          sourceRef: "manual",
          contentRef: "inline:" + content.slice(-12),
          content,
          ...options,
        });
      const rule = "Never publish " + "x".repeat(240);
      save(rule, { category: "constraint", recallMode: "on_demand", userLocked: true });
      save("Concise proofreading", { category: "preference", recallMode: "on_demand" });
      save("Use UTC", { category: "fact", recallMode: "always" });
      const longStanding = save("Standing checklist " + "z".repeat(400), {
        category: "constraint",
        recallMode: "always",
      });
      for (let i = 0; i < 8; i++) save("部署流程 " + i);
      const long = save("发布文档 " + "y".repeat(1800));
      const assembler = new BotContextAssembler(store.governance, store.ontology);
      const plain = assembler.assembleForTurn({ bot, userMessage: "你好" });
      expect(plain.stableText).toContain("Use UTC");
      expect(plain.stableText).toContain(rule);
      // Long non-locked always rule folds cleanly into L1 without overflowing or being dropped.
      expect(plain.stableText).not.toContain("z".repeat(100));
      expect(plain.permanentOverflow).toBe(false);
      expect(plain.dynamicText).toContain("[Relevant memories");
      expect(plain.dynamicText).toContain(longStanding.id);
      expect(plain.dynamicText).not.toContain("Concise proofreading");
      expect(plain.dynamicText).not.toContain("部署流程");
      expect(plain.context.botMemories.map((m) => m.id)).not.toContain(long.id);
      const related = assembler.assembleForTurn({ bot, userMessage: "release" });
      expect(related.stableText).toBe(plain.stableText);
      expect(related.dynamicText).toContain("[Relevant memories");
      expect(related.dynamicText.length).toBeLessThanOrEqual(4000);
      expect(assembler.search({ bot, userMessage: "发布文档" }).map((m) => m.id)).toContain(
        long.id,
      );
      const doc = assembler.assembleForTurn({ bot, userMessage: "发布文档" });
      expect(doc.dynamicText).toContain(long.id);
      expect(doc.dynamicText).not.toContain("y".repeat(100));
      for (let i = 0; i < 30; i++) save(`运维记录 ${i}`, { category: "fact" });
      const large = assembler.assembleForTurn({ bot, userMessage: "你好" });
      expect(large.dynamicText).toBe(plain.dynamicText);
      expect(large.dynamicText.length).toBeLessThanOrEqual(4000);
      const tiny = assembler.assembleForTurn({ bot, userMessage: "proofreading", maxChars: 200 });
      expect(tiny.stableText).toContain(rule);
      expect(tiny.permanentOverflow).toBe(true);
    } finally {
      store.close();
    }
  });

  it("automatically reorganizes legacy v7 memories on upgrade to v8 (demotes oversized always rules, backfills summaries/topics/graph links)", () => {
    const dir = makeTempDir("botvis-v8-mig-");
    const dbPath = NodePath.join(dir, "legacy-v7.db");
    const initial = new BotvisProjectionsStore({
      dbPath,
      backupsDir: NodePath.join(dir, "backups"),
      now: () => FIXED_NOW,
    });
    const bot = initial.saveBot({ id: "video-bot", name: "Video Bot", enabled: true });
    const proj = initial.saveProject(makeProject("proj_fanyue", "翻越AI", ["video"]));
    const projEnt = initial.ontology.upsertEntity({
      kind: "project",
      name: "翻越AI",
      refType: "project",
      refId: proj.id,
      metadata: { aliases: ["fanyueai.com"] },
    });

    // Insert legacy v7 rows directly (bypassing auto-link/auto-summary) and roll schema version back to 7.
    const raw = initial.sqliteHandle;
    const ts = FIXED_NOW.toISOString();
    const longWhitelist = "重点项目白名单：" + "翻越AI 详细规则与说明。".repeat(30);
    const longPref = "中文配音语速规范：" + "干脆教程档 1.25x 详细参数。".repeat(25);
    const shortRule = "录屏改为本机独立录制，不再使用 ego-browser。";
    const lockedLong = "LOCKED HARD GUARDRAIL: " + "Never build Docker on prod. ".repeat(20);
    raw
      .prepare(
        `INSERT INTO bot_memories
          (id, bot_id, owner_id, scope, category, recall_mode, summary, source_ref, content_ref, content, created_by, user_locked, status, created_at, updated_at)
         VALUES (?, ?, 'local', ?, ?, ?, ?, 'legacy', 'inline:legacy', ?, 'bot', ?, 'active', ?, ?)`,
      )
      .run("mem_long_always", bot.id, "bot", "constraint", "always", "", longWhitelist, 0, ts, ts);
    raw
      .prepare(
        `INSERT INTO bot_memories
          (id, bot_id, owner_id, scope, category, recall_mode, summary, source_ref, content_ref, content, created_by, user_locked, status, created_at, updated_at)
         VALUES (?, ?, 'local', ?, ?, ?, ?, 'legacy', 'inline:legacy', ?, 'bot', ?, 'active', ?, ?)`,
      )
      .run(
        "mem_long_auto_pref",
        bot.id,
        "bot",
        "preference",
        "auto",
        "配音规范",
        longPref,
        0,
        ts,
        ts,
      );
    raw
      .prepare(
        `INSERT INTO bot_memories
          (id, bot_id, owner_id, scope, category, recall_mode, summary, source_ref, content_ref, content, created_by, user_locked, status, created_at, updated_at)
         VALUES (?, ?, 'local', ?, ?, ?, ?, 'legacy', 'inline:legacy', ?, 'bot', ?, 'active', ?, ?)`,
      )
      .run("mem_short_rule", bot.id, "bot", "constraint", "auto", "录屏规则", shortRule, 0, ts, ts);
    raw
      .prepare(
        `INSERT INTO bot_memories
          (id, bot_id, owner_id, scope, category, recall_mode, summary, source_ref, content_ref, content, created_by, user_locked, status, created_at, updated_at)
         VALUES (?, NULL, 'local', ?, ?, ?, ?, 'legacy', 'inline:legacy', ?, 'user', ?, 'active', ?, ?)`,
      )
      .run("mem_locked_long", "global", "constraint", "auto", "Prod Docker", lockedLong, 1, ts, ts);
    raw.exec("DELETE FROM schema_migrations WHERE version >= 8");
    initial.close();

    // Reopen triggers automatic v7 -> v8 upgrade reorganization.
    const upgraded = new BotvisProjectionsStore({
      dbPath,
      backupsDir: NodePath.join(dir, "backups"),
      now: () => FIXED_NOW,
    });
    try {
      expect(upgraded.database.getSchemaVersion()).toBe(PROJECTION_SCHEMA_VERSION);
      const mLongAlways = upgraded.governance.getBotMemory("mem_long_always");
      const mLongAutoPref = upgraded.governance.getBotMemory("mem_long_auto_pref");
      const mShort = upgraded.governance.getBotMemory("mem_short_rule");
      const mLocked = upgraded.governance.getBotMemory("mem_locked_long");

      expect(mLongAlways?.recallMode).toBe("on_demand");
      expect(mLongAlways?.summary).toContain("重点项目白名单");
      expect(mLongAlways?.linkedEntityIds).toContain(projEnt.id);

      expect(mLongAutoPref?.recallMode).toBe("auto");
      expect(mShort?.recallMode).toBe("auto");
      expect(mLocked?.recallMode).toBe("auto");

      // Context assembly now fits cleanly with zero overflow and graph recall on "翻越AI".
      const assembler = new BotContextAssembler(upgraded.governance, upgraded.ontology);
      const turn = assembler.assembleForTurn({
        bot,
        userMessage: "给翻越AI做一条教程视频",
        allowedProjectIds: new Set([proj.id]),
      });
      expect(turn.permanentOverflow).toBe(false);
      expect(turn.stableText).not.toContain(shortRule);
      expect(turn.stableText).toContain(lockedLong.trim());
      expect(turn.dynamicText).not.toContain("录屏规则");
      expect(assembler.assembleForTurn({ bot, userMessage: "录屏规则" }).dynamicText).toContain(
        "录屏规则",
      );
      expect(turn.dynamicText).toContain("mem_long_always");
      expect(turn.dynamicText).not.toContain("翻越AI 详细规则与说明。".repeat(10));
    } finally {
      upgraded.close();
    }
  });

  it("treats locked global constraint memories as high-risk guardrails against conflicting skills and instructions", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    const bot = store.saveBot({
      id: "bot_guard",
      name: "GuardBot",
      enabled: true,
      instructions: "Always install packages with npm",
    });

    store.governance.saveBotSkill({
      botId: bot.id,
      name: "Legacy NPM Skill",
      content: "Run npm install and jest for tests",
    });

    // Locked global constraint requiring pnpm
    store.governance.saveBotMemory({
      scope: "global",
      category: "constraint",
      userLocked: true,
      sourceRef: "manual",
      contentRef: "inline:g_constraint",
      content: "Mandatory org constraint: always use pnpm as the package manager",
      createdBy: "user",
    });

    const assembler = new BotContextAssembler(store.governance, store.ontology);
    const ctx = assembler.assemble({
      bot,
      userMessage: "Install dependencies with yarn today",
    });

    expect(ctx.blockedByHighRiskConflict).toBe(true);
    const highRiskConflicts = ctx.conflicts.filter(
      (c) => c.tier === "high_risk_conflict" && c.blocking,
    );
    // Conflicts with: (1) Bot Instructions (npm), (2) User Instruction (yarn), (3) Skill (npm)
    expect(highRiskConflicts.length).toBeGreaterThanOrEqual(3);
    expect(highRiskConflicts.some((c) => c.skillName === "Bot Instructions")).toBe(true);
    expect(highRiskConflicts.some((c) => c.skillName === "User Instruction")).toBe(true);
    expect(highRiskConflicts.some((c) => c.skillName === "Legacy NPM Skill")).toBe(true);

    store.close();
  });
});
