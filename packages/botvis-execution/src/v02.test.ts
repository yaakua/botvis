// @effect-diagnostics nodeBuiltinImport:off globalDate:off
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
  SecretAccessDeniedError,
  SecretVaultService,
  ensureExternalDataDirLayout,
  resolveExternalDataDir,
} from "./index.ts";

const FIXED_NOW = new Date("2026-12-04T09:00:00.000Z");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && NodeFS.existsSync(dir)) {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("@botvis/execution v0.2: DataDir, Vault, Memory Evolution, Context Precedence & Bot Schedules", () => {
  it("reconciles a directory whose last memory was removed while the mirror was offline", () => {
    const layout = ensureExternalDataDirLayout(
      resolveExternalDataDir({ cliDataDir: makeTempDir("botvis-index-recovery-") }),
    );
    const store = new BotvisProjectionsStore({ dbPath: layout.stateDbPath, now: () => FIXED_NOW });
    try {
      const mirror = new AssetFileMirror(layout);
      const stop = mirror.bindMemoryStore(store);
      const entry = store.governance.saveBotMemory({
        scope: "global",
        topics: ["流程/应用"],
        category: "constraint",
        sourceRef: "manual",
        contentRef: "a",
        content: "Check every submission",
      });
      const root = NodePath.join(layout.memoriesAssetsDir, "global");
      expect(NodeFS.existsSync(NodePath.join(root, "TOPICS.md"))).toBe(true);
      stop();
      store.governance.deleteBotMemory(entry.id);
      mirror.removeMemory(null, entry.id);
      NodeFS.writeFileSync(NodePath.join(root, "CORE.md"), "Personal notes");
      const dispose = mirror.bindMemoryStore(store);
      expect(NodeFS.existsSync(NodePath.join(root, "TOPICS.md"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(root, "topics"))).toBe(false);
      expect(NodeFS.readFileSync(NodePath.join(root, "CORE.md"), "utf8")).toBe("Personal notes");
      dispose();
    } finally {
      store.close();
    }
  });

  it("resolves external data dir precedence (--data-dir > BOTVIS_DATA_DIR > default), mirrors readable assets, and snapshots before v1->v3 migration", () => {
    const cliDir = makeTempDir("botvis-cli-dir-");
    const envDir = makeTempDir("botvis-env-dir-");

    const fromCli = resolveExternalDataDir({
      argv: ["node", "botvis", "--data-dir", cliDir],
      env: { BOTVIS_DATA_DIR: envDir },
    });
    expect(fromCli.source).toBe("cli_arg");
    expect(fromCli.dataDir).toBe(NodePath.resolve(cliDir));

    const fromEnv = resolveExternalDataDir({
      argv: ["node", "botvis"],
      env: { BOTVIS_DATA_DIR: envDir },
    });
    expect(fromEnv.source).toBe("env");
    expect(fromEnv.dataDir).toBe(NodePath.resolve(envDir));

    const layout = ensureExternalDataDirLayout(fromCli);
    expect(NodeFS.existsSync(layout.stateDir)).toBe(true);
    expect(NodeFS.existsSync(layout.botsAssetsDir)).toBe(true);
    expect(NodeFS.existsSync(layout.memoriesAssetsDir)).toBe(true);
    expect(NodeFS.existsSync(layout.skillsAssetsDir)).toBe(true);
    expect(NodeFS.existsSync(layout.vaultDir)).toBe(true);

    // Simulate a legacy v1 SQLite database before opening with v2 store
    const v1Db = new NodeSqlite.DatabaseSync(layout.stateDbPath);
    v1Db.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations (version, applied_at) VALUES (1, '2026-01-01T00:00:00.000Z');
      CREATE TABLE bots (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
        avatar TEXT, description TEXT, policy_ref TEXT, tags TEXT NOT NULL DEFAULT '[]',
        capabilities TEXT NOT NULL DEFAULT '[]', provider TEXT, model TEXT,
        allowed_root_group_ids TEXT NOT NULL DEFAULT '[]', allowed_tags TEXT NOT NULL DEFAULT '[]',
        tool_whitelist TEXT NOT NULL DEFAULT '[]', skills TEXT NOT NULL DEFAULT '[]',
        permission_mode TEXT, trigger_statuses TEXT NOT NULL DEFAULT '[]', fallback_bot_id TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE bot_memories (
        id TEXT PRIMARY KEY, bot_id TEXT NOT NULL,
        scope TEXT NOT NULL CHECK (scope IN ('global', 'project', 'task', 'conversation')),
        project_id TEXT, task_id TEXT, conversation_id TEXT,
        source_ref TEXT NOT NULL, content_ref TEXT NOT NULL, content TEXT,
        created_by TEXT NOT NULL DEFAULT 'system', user_locked INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO bot_memories (id, bot_id, scope, source_ref, content_ref, content, created_at, updated_at)
      VALUES ('mem_v1', 'bot_1', 'global', 'manual', 'inline:v1', 'Legacy global memory', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    `);
    v1Db.close();

    const store = new BotvisProjectionsStore({
      dbPath: layout.stateDbPath,
      backupsDir: layout.backupsDir,
      now: () => FIXED_NOW,
    });
    expect(store.database.getSchemaVersion()).toBe(7);
    expect(store.database.lastPreUpgradeBackupDir).not.toBeNull();
    expect(NodeFS.existsSync(store.database.lastPreUpgradeBackupDir!)).toBe(true);
    expect(store.governance.getBotMemory("mem_v1")?.scope).toBe("bot");
    expect(store.governance.getBotMemory("mem_v1")?.botId).toBe("bot_1");
    expect(store.governance.getBotMemory("mem_v1")?.recallMode).toBe("auto");

    // Upgraded DB preserves v1 'global' memory and now accepts 'bot' scope as alias
    expect(store.governance.getBotMemory("mem_v1")?.topics).toEqual([]);
    const entity = store.ontology.upsertEntity({ name: "App Store", kind: "concept" });
    const memV2 = store.governance.saveBotMemory({
      topics: ["发布/iOS"],
      botId: "bot_1",
      scope: "bot",
      sourceRef: "manual",
      contentRef: "inline:v2",
      content: "Use pnpm across all projects",
      recallMode: "on_demand",
      createdBy: "user",
    });
    const botLevelMemories = store.governance.listBotMemories({ botId: "bot_1", scope: "bot" });
    expect(botLevelMemories.map((m) => m.id)).toEqual(expect.arrayContaining(["mem_v1", memV2.id]));

    // Mirror bots, memories, and skills to human-readable files and verify readback
    const bot = store.saveBot({
      id: "bot_1",
      name: "OpsBot",
      enabled: true,
      instructions: "Manage websites safely",
      projectScope: { mode: "all" },
    });
    const skill = store.governance.saveBotSkill({
      botId: bot.id,
      name: "Deploy Check",
      content: "1. Run tests\n2. Verify health",
    });
    const mirror = new AssetFileMirror(layout);
    mirror.writeBot(bot);
    mirror.writeMemory(memV2);
    mirror.writeSkill(skill);

    const readBack = mirror.readAllMirroredAssets();
    expect(readBack.bots.map((b) => b.id)).toEqual(["bot_1"]);
    expect(readBack.memories.map((m) => m.id)).toEqual([memV2.id]);
    expect(readBack.memories[0]?.recallMode).toBe("on_demand");
    expect(readBack.skills.map((s) => s.id)).toEqual([skill.id]);
    store.governance.updateBotMemory(memV2.id, { summary: "Preferred package manager" });
    expect(store.governance.getBotMemory(memV2.id)?.recallMode).toBe("on_demand");
    store.governance.updateBotMemory(memV2.id, { recallMode: "always" });
    store.ontology.linkMemoryToEntity(memV2.id, entity.id, "context");
    const restored = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    restored.importMigrationBundle(store.exportMigrationBundle(layout.dataDir), new Set());
    expect(restored.governance.getBotMemory(memV2.id)?.recallMode).toBe("always");
    expect(restored.governance.getBotMemory(memV2.id)?.topics).toEqual(["发布/iOS"]);
    expect(restored.ontology.getEntity(entity.id)?.name).toBe(entity.name);
    expect(restored.ontology.listMemoryEntityLinks({ memoryId: memV2.id })[0]?.role).toBe(
      "context",
    );
    restored.close();
    store.close();
  });

  it("supports dual-track memory evolution (silent auto-record + MemoryProposal resolve for all 5 actions)", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    const bot = store.saveBot({
      id: "bot_mem",
      name: "MemoryBot",
      enabled: true,
      memoryPolicy: {
        autoRecordRoutineFacts: true,
        confirmOnConflictUpdate: true,
        confirmOnForget: true,
        confirmOnCrossProjectPromote: true,
      },
    });

    // 1. Silent auto-record for routine non-conflicting fact
    const first = store.governance.autoRecordRoutineMemory({
      botId: bot.id,
      scope: "bot",
      content: "Always use npm for web builds",
      memoryPolicy: bot.memoryPolicy,
    });
    expect(first.recorded).not.toBeNull();
    expect(first.recorded?.createdBy).toBe("bot_auto");
    expect(first.proposal).toBeNull();
    const linked = store.ontology.upsertEntity({ name: "Build host", kind: "environment" });
    store.ontology.linkMemoryToEntity(first.recorded!.id, linked.id, "decision");
    store.governance.updateBotMemory(first.recorded!.id, {
      recallMode: "on_demand",
      topics: ["Build/web"],
    });

    // Plaintext secret is still rejected during auto-record
    expect(() =>
      store.governance.autoRecordRoutineMemory({
        botId: bot.id,
        scope: "bot",
        content: "Use token sk-ant-api03-1234567890abcdefghijklmnop",
        memoryPolicy: bot.memoryPolicy,
      }),
    ).toThrow(PlaintextSecretError);

    // 2. Conflicting statement creates an 'update' MemoryProposal instead of overwriting
    const conflicting = store.governance.autoRecordRoutineMemory({
      botId: bot.id,
      scope: "bot",
      content: "Switch to pnpm across all web repos",
      sourceRef: "turn:change-manager",
      memoryPolicy: bot.memoryPolicy,
    });
    expect(conflicting.recorded).toBeNull();
    expect(conflicting.proposal?.action).toBe("update");
    expect(conflicting.proposal?.targetMemoryId).toBe(first.recorded!.id);
    const replay = () =>
      store.governance.autoRecordRoutineMemory({
        botId: bot.id,
        scope: "bot",
        content: "Switch to pnpm across all web repos",
        sourceRef: "turn:change-manager",
      });
    expect(replay()).toEqual({ recorded: null, proposal: null });

    const resolvedUpdate = store.governance.resolveMemoryProposal(conflicting.proposal!.id, {
      decision: "edit",
      editedContent: "Always use pnpm v10 for all web repos",
    });
    expect(resolvedUpdate.proposal.status).toBe("edited");
    expect(resolvedUpdate.memory?.sourceRef).toBe("turn:change-manager");
    expect(resolvedUpdate.memory?.content).toBe("Always use pnpm v10 for all web repos");
    expect(resolvedUpdate.memory?.recallMode).toBe("on_demand");
    expect(resolvedUpdate.memory?.topics).toEqual(["Build/web"]);
    expect(store.governance.getBotMemory(first.recorded!.id)?.topics).toEqual([]);
    expect(store.ontology.listMemoryEntityLinks({ entityId: linked.id })).toMatchObject([
      { memoryId: resolvedUpdate.memory!.id, role: "decision" },
    ]);
    expect(resolvedUpdate.memory?.summary).toBe(resolvedUpdate.memory?.content);
    expect(replay()).toEqual({ recorded: null, proposal: null });
    expect(store.governance.getBotMemory(first.recorded!.id)?.status).toBe("superseded");

    // 3. promote_memory (project -> bot) & promote_to_skill & forget
    const projMem = store.governance.saveBotMemory({
      botId: bot.id,
      scope: "project",
      projectId: "proj_1",
      sourceRef: "chat",
      contentRef: "inline:pm1",
      content: "Always verify /healthz endpoint after container switch",
    });
    const promoteProp = store.governance.createMemoryProposal({
      botId: bot.id,
      action: "promote_memory",
      targetScope: "bot",
      targetMemoryId: projMem.id,
      proposedContent: "Always verify /healthz endpoint after container switch",
      reason: "Reusable across all container services",
    });
    const promoted = store.governance.resolveMemoryProposal(promoteProp.id, { decision: "accept" });
    expect(promoted.memory?.scope).toBe("bot");

    const skillProp = store.governance.createMemoryProposal({
      botId: bot.id,
      action: "promote_to_skill",
      targetScope: "skill",
      proposedSkillName: "Container Health SOP",
      proposedContent: "Step 1: Check container logs\nStep 2: Curl /healthz",
      reason: "Repeatable multi-step troubleshooting checklist",
    });
    const promotedSkill = store.governance.resolveMemoryProposal(skillProp.id, {
      decision: "accept",
    });
    expect(promotedSkill.skill?.name).toBe("Container Health SOP");

    const forgetProp = store.governance.createMemoryProposal({
      botId: bot.id,
      action: "forget",
      targetScope: "bot",
      targetMemoryId: promoted.memory!.id,
      proposedContent: "Obsolete health check rule",
      reason: "No longer needed",
    });
    const forgotten = store.governance.resolveMemoryProposal(forgetProp.id, { decision: "accept" });
    expect(forgotten.memory?.status).toBe("forgotten");

    store.close();
  });

  it("deduplicates routine facts per scope and never replays forgotten or rejected writes", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    const governance = store.governance;
    const first = {
      scope: "project",
      projectId: "web",
      botId: "a",
      content: "Use pnpm.",
      sourceRef: "message:1",
    } as const;
    const memory = governance.autoRecordRoutineMemory(first).recorded!;
    const noChange = { recorded: null, proposal: null };
    expect(governance.autoRecordRoutineMemory({ ...first, content: "Use npm" })).toEqual(noChange);
    expect(
      governance.autoRecordRoutineMemory({
        ...first,
        content: "  use   PNPM。 ",
        sourceRef: "message:2",
      }),
    ).toEqual(noChange);
    expect(
      governance.autoRecordRoutineMemory({ ...first, projectId: "api" }).recorded,
    ).toBeTruthy();
    governance.updateBotMemory(memory.id, { userLocked: true });
    const change = {
      ...first,
      content: "Use npm",
      sourceRef: "message:3",
      memoryPolicy: { confirmOnConflictUpdate: false },
    };
    const pending = governance.autoRecordRoutineMemory(change).proposal!;
    expect(pending.targetMemoryId).toBe(memory.id);
    expect(
      governance.autoRecordRoutineMemory({
        ...change,
        sourceRef: "message:3b",
        content: "Use  NPM!",
      }),
    ).toEqual(noChange);
    governance.resolveMemoryProposal(pending.id, { decision: "reject" });
    const stale = governance.autoRecordRoutineMemory({ ...change, sourceRef: "message:3c" });
    governance.updateBotMemory(memory.id, { status: "forgotten" });
    expect(() =>
      governance.resolveMemoryProposal(stale.proposal!.id, { decision: "accept" }),
    ).toThrow(/no longer active/);
    expect(governance.autoRecordRoutineMemory(change)).toEqual(noChange);
    expect(governance.autoRecordRoutineMemory(first)).toEqual(noChange);
    expect(
      governance.autoRecordRoutineMemory({ ...first, sourceRef: "message:4" }).recorded,
    ).toBeTruthy();
    const task = { ...first, scope: "task", taskId: "task-1" } as const;
    const original = governance.autoRecordRoutineMemory(task).recorded!;
    const conflict = { ...task, content: "Use npm", sourceRef: "message:3" };
    const proposal = governance.autoRecordRoutineMemory(conflict).proposal!;
    const accepted = governance.resolveMemoryProposal(proposal.id, { decision: "accept" });
    expect(accepted.memory).toMatchObject({
      scope: "task",
      projectId: task.projectId,
      taskId: task.taskId,
      supersedesMemoryId: original.id,
    });
    expect(governance.autoRecordRoutineMemory(conflict)).toEqual(noChange);
    store.close();
  });

  it("preserves the source and ontology when reviewing an ordinary project history proposal", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    const { governance, ontology } = store;
    const project = ontology.upsertEntity({ name: "Release", kind: "project" });
    const decision = ontology.upsertEntity({ name: "Staging", kind: "decision" });
    const proposal = governance.createMemoryProposal({
      botId: "global",
      action: "add",
      targetScope: "project",
      targetProjectId: "web",
      proposedContent: "Use staging",
      sourceRef: "turn:project:1",
      linkedEntityIds: [project.id, decision.id],
    });
    expect(governance.listMemoryProposals({ status: "pending", targetScope: "project" })).toEqual([
      proposal,
    ]);
    const { memory } = governance.resolveMemoryProposal(proposal.id, { decision: "accept" });
    expect(memory).toMatchObject({
      botId: null,
      sourceBotId: null,
      scope: "project",
      projectId: "web",
      sourceRef: "turn:project:1",
      linkedEntityIds: [project.id, decision.id],
    });
    expect(governance.listBotMemories({ scope: "global" })).toEqual([]);
    expect(
      ontology.listMemoryEntityLinks({ memoryId: memory!.id, entityId: decision.id }),
    ).toMatchObject([{ role: "decision" }]);
    const stale = governance.createMemoryProposal({
      botId: "global",
      action: "add",
      targetScope: "project",
      targetProjectId: "web",
      proposedContent: "Keep the project",
      linkedEntityIds: [project.id, decision.id],
    });
    ontology.updateEntity(decision.id, { status: "archived" });
    expect(
      governance.resolveMemoryProposal(stale.id, { decision: "accept" }).memory?.linkedEntityIds,
    ).toEqual([project.id]);
    store.close();
  });

  it("suppresses historical sources and old content after edits, rejection, deletion and migration", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    const { governance } = store;
    const guard = governance.memoryHistoryGuard();
    const candidate = {
      botId: "a",
      scope: "project",
      projectId: "web",
      category: "fact",
      content: "Original content",
      sourceRefs: ["turn:thread:1"],
    } as const;
    expect(guard(candidate)).toBe("allow");
    expect(guard({ ...candidate, sourceRefs: [] })).toBe("review");
    expect(() =>
      store.database.transaction(() => {
        governance.saveBotMemory({
          ...candidate,
          sourceRef: "turn:thread:1",
          contentRef: "inline:f",
        });
        throw new Error("rollback");
      }),
    ).toThrow("rollback");
    expect(guard(candidate)).toBe("allow");
    const entry = governance.saveBotMemory({
      ...candidate,
      sourceRef: "turn:thread:1",
      contentRef: "inline:f",
    });
    governance.updateBotMemory(entry.id, { content: "Edited content", category: "constraint" });
    const next = { ...candidate, sourceRefs: ["turn:thread:2"], content: "A new preference" };
    expect(guard({ ...next, category: "preference" })).toBe("review");
    expect(guard({ ...next, category: "constraint", projectId: "api" })).toBe("allow");
    governance.deleteBotMemory(entry.id);
    const proposal = {
      botId: "global",
      action: "add",
      targetScope: "project",
      targetProjectId: "web",
      proposedContent: "Rejected content",
      sourceRef: "turn:thread:3",
      category: "constraint",
    } as const;
    const rejected = governance.createMemoryProposal(proposal);
    expect(guard(next)).toBe("allow");
    expect(guard({ ...next, content: proposal.proposedContent })).toBe("skip");
    governance.resolveMemoryProposal(rejected.id, { decision: "reject" });
    const history = store.database.memoryHistory;
    const pending = governance.createMemoryProposal({
      ...proposal,
      id: "history_v1_proposal_pending",
      sourceRef: "turn:pending",
      proposedContent: "Pending backfill",
    });
    const unrelated = governance.createMemoryProposal({
      ...proposal,
      id: "ordinary_proposal",
      sourceRef: "turn:other",
      proposedContent: "Pending manual approval",
    });
    expect(history.hasPendingProposals()).toBe(true);
    const edited = governance.createMemoryProposal({
      ...proposal,
      id: "history_v1_proposal_edited",
      proposedContent: "Old proposal",
      sourceRef: "turn:thread:4",
    });
    governance.resolveMemoryProposal(edited.id, {
      decision: "edit",
      editedContent: "Changed proposal",
    });
    history.removePendingProposals();
    expect(history.hasPendingProposals()).toBe(false);
    expect(governance.getMemoryProposal(pending.id)).toBeNull();
    expect(governance.getMemoryProposal(edited.id)?.status).toBe("edited");
    expect(governance.getMemoryProposal(unrelated.id)?.status).toBe("pending");
    expect(guard({ ...next, sourceRefs: ["turn:pending"] })).toBe("skip");
    for (const status of ["forgotten", "superseded"] as const) {
      const saved = governance.saveBotMemory({
        ...candidate,
        sourceRef: `turn:thread:${status}`,
        content: status,
        contentRef: "inline:m",
      });
      governance.updateBotMemory(saved.id, { status });
    }
    for (const sourceRef of [
      "manual",
      "conversation:legacy",
      "import:legacy",
      "conversation:legacy:m1",
      "reply:botvis:conv:c1:m2",
    ]) {
      governance.saveBotMemory({
        botId: "a",
        scope: "bot",
        sourceRef,
        content: "Old wording",
        contentRef: "inline:legacy",
      });
    }
    const restored = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    const bundle = store.exportMigrationBundle("/unused");
    expect(bundle.memoryHistoryKeys?.every((key) => /^[0-9a-f]{64}$/.test(key))).toBe(true);
    restored.importMigrationBundle(bundle, new Set());
    for (const check of [guard, restored.governance.memoryHistoryGuard()]) {
      for (const content of [
        " original    CONTENT。",
        "Edited content",
        "Rejected content",
        "Old proposal",
        "Changed proposal",
        "forgotten",
        "superseded",
      ]) {
        expect(check({ ...next, content })).toBe("skip");
      }
      expect(check({ ...next, sourceRefs: ["alias", "turn:thread:1"] })).toBe("skip");
      expect(check({ ...next, sourceRefs: ["turn:thread:3"] })).toBe("skip");
      expect(check({ ...candidate, projectId: "api" })).toBe("skip");
      expect(check({ ...candidate, scope: "bot", projectId: null })).toBe("skip");
      expect(check({ ...candidate, scope: "global", projectId: null })).toBe("skip");
      expect(check({ ...next, scope: "bot", projectId: null, sourceRefs: ["turn:thread:3"] })).toBe(
        "skip",
      );
      for (const alias of ["conversation:legacy:m1", "reply:botvis:conv:c1:m2"]) {
        expect(check({ ...next, sourceRefs: ["turn:thread:2", alias] })).toBe("skip");
      }
      expect(check({ ...candidate, sourceRefs: ["turn:thread:2"], projectId: "api" })).toBe(
        "allow",
      );
      expect(
        check({
          ...next,
          projectId: "api",
          sourceRefs: ["turn:thread:2", "manual", "conversation:legacy", "import:legacy"],
        }),
      ).toBe("allow");
    }
    restored.close();
    store.close();
  });

  it("recovers pre-v7 deleted sources and original proposals from historical events", () => {
    const root = makeTempDir("botvis-history-upgrade-");
    const options = { dbPath: NodePath.join(root, "v6.sqlite"), backupsDir: root };
    const legacy = new BotvisProjectionsStore(options);
    legacy.events.append("memory", "removed", "memory.saved", {
      scope: "bot",
      botId: "first",
      sourceRef: "turn:removed",
    });
    legacy.events.append("memory", "removed", "memory.deleted", { memoryId: "removed" });
    legacy.events.append("memory", "opaque", "memory.saved", {
      scope: "bot",
      botId: "second",
      sourceRef: "manual",
    });
    legacy.events.append("memory", "opaque", "memory.deleted", { memoryId: "opaque" });
    legacy.events.append("memory", "edited", "memory.saved", {
      memory: { scope: "bot", botId: "fourth", sourceRef: "auto:conversation" },
    });
    legacy.events.append("memory", "edited", "memory.updated", { memoryId: "edited" });
    legacy.events.append("memory_proposal", "edited", "memory_proposal.created", {
      proposal: { botId: "first", targetScope: "bot", proposedContent: "Discarded wording" },
    });
    legacy.sqliteHandle.exec(
      "DROP TABLE IF EXISTS memory_history_keys; DELETE FROM schema_migrations WHERE version >= 7",
    );
    legacy.close();
    const store = new BotvisProjectionsStore(options);
    expect(store.database.lastPreUpgradeBackupDir).toContain("pre-upgrade-v6-to-v7");
    const guard = store.governance.memoryHistoryGuard();
    const input = {
      botId: "first",
      scope: "bot",
      projectId: null,
      category: "fact",
      sourceRefs: ["turn:removed"],
      content: "Original",
    } as const;
    expect(guard(input)).toBe("skip");
    expect(guard({ ...input, botId: "second" })).toBe("review");
    expect(guard({ ...input, botId: "third" })).toBe("allow");
    expect(guard({ ...input, botId: "fourth" })).toBe("review");
    expect(guard({ ...input, sourceRefs: ["turn:alias"], content: "Discarded wording" })).toBe(
      "skip",
    );
    store.close();
  });

  it("supersedes an auto-recorded preference atomically when confirmation is disabled", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    const governance = store.governance;
    const input = {
      botId: "a",
      scope: "bot",
      content: "Use Vitest",
      memoryPolicy: { confirmOnConflictUpdate: false },
    } as const;
    const first = governance.autoRecordRoutineMemory(input).recorded!;
    governance.updateBotMemory(first.id, { recallMode: "always", topics: ["CI/Tests"] });
    const entity = store.ontology.upsertEntity({ name: "CI", kind: "environment" });
    store.ontology.linkMemoryToEntity(first.id, entity.id, "constraint");
    expect(() =>
      governance.autoRecordRoutineMemory({
        ...input,
        content: "Use Jest",
        summary: "Use token sk-ant-api03-1234567890abcdefghijklmnop",
      }),
    ).toThrow(PlaintextSecretError);
    expect(governance.getBotMemory(first.id)?.status).toBe("active");
    const update = governance.autoRecordRoutineMemory({ ...input, content: "Use Jest" });
    expect(update.recorded?.supersedesMemoryId).toBe(first.id);
    expect(update.recorded?.recallMode).toBe("always");
    expect(update.recorded?.topics).toEqual(["CI/Tests"]);
    expect(store.ontology.listMemoryEntityLinks()).toMatchObject([
      { memoryId: update.recorded!.id, role: "constraint" },
    ]);
    expect(governance.getBotMemory(first.id)?.status).toBe("superseded");
    store.close();
  });

  it("enforces 7-level BotContextAssembler precedence and 3-tier conflict detection & resolution", () => {
    let clockMs = FIXED_NOW.getTime();
    const store = new BotvisProjectionsStore({ now: () => new Date(clockMs) });
    const bot = store.saveBot({
      id: "bot_ctx",
      name: "ContextBot",
      enabled: true,
      instructions: "Follow guardrails first",
    });

    // Older skill specifying pnpm + docker + safe deploy
    const skill = store.governance.saveBotSkill({
      botId: bot.id,
      name: "Web Release SOP",
      version: "1.0.0",
      content: "Install deps with pnpm, run in docker, deploy via cnb registry image.",
    });

    clockMs += 60_000;

    // Tier 1: Project memory overrides Skill default (systemd vs docker)
    store.governance.saveBotMemory({
      botId: bot.id,
      scope: "project",
      projectId: "proj_legacy",
      sourceRef: "manual",
      contentRef: "inline:pm_systemd",
      content: "This legacy server runs with systemd on port 8080",
    });

    // Tier 2: Newer userLocked Bot memory conflicts with Skill (bun vs pnpm)
    const botMem = store.governance.saveBotMemory({
      botId: bot.id,
      scope: "bot",
      sourceRef: "manual",
      contentRef: "inline:bm_bun",
      content: "Use bun across all repositories now",
      userLocked: true,
      createdBy: "user",
    });

    const assembler = new BotContextAssembler(store.governance);
    const ctx = assembler.assemble({
      bot,
      projectId: "proj_legacy",
    });

    expect(ctx.precedenceOrder).toEqual([
      "guardrails",
      "current_turn_and_conversation",
      "project_memory",
      "related_project_memory",
      "skill",
      "bot_memory",
      "global_memory",
    ]);
    expect(ctx.autoOverrideNotes.length).toBeGreaterThanOrEqual(1);
    expect(
      ctx.conflicts.some((c) => c.tier === "local_override" && c.status === "auto_resolved"),
    ).toBe(true);
    expect(ctx.conflicts.some((c) => c.tier === "soft_conflict" && c.status === "pending")).toBe(
      true,
    );
    expect(ctx.blockedByHighRiskConflict).toBe(false);

    // Resolve Tier 2 conflict by preferring memory and updating skill
    const resolved = assembler.resolveConflict({
      botId: bot.id,
      choice: "prefer_memory_update_skill",
      memoryId: botMem.id,
      skillId: skill.id,
    });
    expect(resolved.updatedSkill?.version).toBe("1.0.1");
    expect(resolved.updatedSkill?.content).toContain("Use bun across all repositories now");

    // Tier 3: High-risk conflict (direct prod docker build vs cnb registry deploy) blocks execution
    store.governance.saveBotMemory({
      botId: bot.id,
      scope: "project",
      projectId: "proj_prod",
      sourceRef: "manual",
      contentRef: "inline:pm_risk",
      content: "Run docker build directly on production server",
    });
    const highRiskCtx = assembler.assemble({ bot, projectId: "proj_prod" });
    expect(highRiskCtx.blockedByHighRiskConflict).toBe(true);
    expect(
      highRiskCtx.conflicts.some(
        (c) => c.tier === "high_risk_conflict" && c.blocking && c.requiresApproval,
      ),
    ).toBe(true);

    store.close();
  });

  it("dynamically resolves Bot projectScope and inherits Bot memories & skills on inherit_bot schedule trigger", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    const bot = store.saveBot({
      id: "bot_fleet",
      name: "WebFleetBot",
      enabled: true,
      instructions: "Keep all web sites healthy",
      projectScope: { mode: "filter", tags: ["web"] },
    });
    store.governance.saveBotMemory({
      botId: bot.id,
      scope: "bot",
      sourceRef: "manual",
      contentRef: "inline:m1",
      content: "Report SSL expiry under 14 days",
    });
    store.governance.saveBotSkill({
      botId: bot.id,
      name: "SSL Audit",
      content: "Verify TLS certificate chain and HTTP 200 status",
    });

    const conv = store.inbox.createConversation({
      botId: bot.id,
      title: "Fleet Ops",
      scope: "bot",
    });

    const makeProj = (idVal: string, name: string, tags: string[]) =>
      store.saveProject({
        id: idVal,
        rootGroupId: "rg_1",
        hostId: "local",
        name,
        realPath: `/tmp/${name}`,
        workspaceRoot: `/tmp/${name}`,
        gitCommonDir: null,
        remoteUrl: null,
        defaultBranch: "main",
        scanFingerprint: "fp",
        kind: tags.includes("web") ? "web" : "infra",
        derivedTags: tags,
        userTags: [],
        aliases: [],
        logoRef: null,
        userLogoRef: null,
        status: "active",
        lastSeenAt: FIXED_NOW.toISOString(),
      });

    makeProj("p_web_1", "site-one", ["web"]);
    makeProj("p_infra_1", "k8s-core", ["infra"]);

    const sched = store.schedules.createSchedule({
      name: "Daily Web Health",
      promptTemplate: "Check homepage and SSL",
      cron: "0 9 * * *",
      botId: bot.id,
      projectScopeMode: "inherit_bot",
      inheritBotMemory: true,
      inheritBotSkills: true,
      executorOverride: { roleHint: "readonly-diagnostics", permissionMode: "read_only" },
      reportConversationId: conv.id,
    });

    // Add a second web project AFTER creating the schedule -> inherit_bot must automatically include it!
    makeProj("p_web_2", "site-two", ["web"]);

    const triggered = store.schedules.triggerSchedule(sched.id, {
      scheduledAt: "2026-12-05T09:00:00.000Z",
      now: FIXED_NOW,
    });
    expect(triggered.occurrence.resolvedProjectIds?.sort()).toEqual(["p_web_1", "p_web_2"]);
    // Framework never auto-splits schedules into per-project child tasks; AI decides on demand.
    expect(triggered.childTasks).toHaveLength(0);
    expect(triggered.rootTask?.scope).toBe("bot");
    expect(triggered.rootTask?.primaryProjectId).toBeNull();
    expect(triggered.occurrence.contextSummary).toContain("Memories: 1 bot");
    expect(triggered.occurrence.contextSummary).toContain("SSL Audit");

    const convMessages = store.inbox.listConversationMessages(conv.id, 20);
    expect(convMessages.some((m) => m.content?.includes("Daily Web Health"))).toBe(true);

    // Default schedule without explicit projectScopeMode runs as a Bot-only task (no project fan-out).
    const botOnlySched = store.schedules.createSchedule({
      name: "Daily Account Warmup",
      promptTemplate: "Run daily social engagement check",
      cron: "0 16 * * *",
      botId: bot.id,
      reportConversationId: conv.id,
    });
    expect(botOnlySched.projectScopeMode).toBe("none");
    expect(botOnlySched.targetScope).toBe("bot");
    const botOnlyTriggered = store.schedules.triggerSchedule(botOnlySched.id, {
      scheduledAt: "2026-12-05T16:00:00.000Z",
      now: FIXED_NOW,
    });
    expect(botOnlyTriggered.occurrence.resolvedProjectIds).toEqual([]);
    expect(botOnlyTriggered.childTasks).toHaveLength(0);
    expect(botOnlyTriggered.rootTask).not.toBeNull();

    // inherit_bot on an unrestricted Bot (projectScope.mode === "all") must NOT fan out across all repos.
    const allScopeBot = store.saveBot({
      id: "bot_unrestricted",
      name: "Unrestricted Bot",
      enabled: true,
      projectScope: { mode: "all" },
    });
    const allScopeSched = store.schedules.createSchedule({
      name: "Social Warmup",
      promptTemplate: "Run daily social check",
      cron: "23 16 * * *",
      botId: allScopeBot.id,
      projectScopeMode: "inherit_bot",
    });
    const allScopeTriggered = store.schedules.triggerSchedule(allScopeSched.id, {
      scheduledAt: "2026-12-05T16:23:00.000Z",
      now: FIXED_NOW,
    });
    expect(allScopeTriggered.occurrence.resolvedProjectIds).toEqual([]);
    expect(allScopeTriggered.childTasks).toHaveLength(0);
    expect(allScopeTriggered.rootTask).not.toBeNull();

    store.close();
  });

  it("encrypts Secret Vault at rest, enforces scope/approval on ephemeral resolve, redacts output, and exports/imports encrypted archives & .env", () => {
    const dir = makeTempDir("botvis-vault-");
    const layout = ensureExternalDataDirLayout(resolveExternalDataDir({ cliDataDir: dir }));
    const store = new BotvisProjectionsStore({ dbPath: layout.stateDbPath, now: () => FIXED_NOW });
    const vault = new SecretVaultService({
      database: store.database,
      vaultFilePath: layout.vaultFilePath,
      now: () => FIXED_NOW,
    });

    const created = vault.createSecret({
      key: "cloudflare/api-token",
      label: "Cloudflare API Token",
      value: "cf_live_super_secret_token_99887766",
      kind: "api_key",
      scope: "bot",
      botId: "bot_ops",
      allowedSkillIds: ["skill_dns"],
      requireApproval: true,
    });
    expect(created.secretRef).toBe("secret://cloudflare/api-token");

    // Plaintext must NEVER appear in the encrypted vault file or SQLite DB
    const rawVaultText = NodeFS.readFileSync(layout.vaultFilePath, "utf8");
    expect(rawVaultText).not.toContain("cf_live_super_secret_token_99887766");
    if (NodePath.sep !== "\\") {
      const mode = NodeFS.statSync(layout.vaultFilePath).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    // Wrong bot denied
    expect(() =>
      vault.resolveSecretForRuntime({
        secretRef: created.secretRef,
        botId: "bot_other",
        skillId: "skill_dns",
        approved: true,
      }),
    ).toThrow(SecretAccessDeniedError);

    // Unapproved denied when requireApproval=true
    expect(() =>
      vault.resolveSecretForRuntime({
        secretRef: created.secretRef,
        botId: "bot_ops",
        skillId: "skill_dns",
        approved: false,
      }),
    ).toThrow(SecretAccessDeniedError);

    // Authorized & approved ephemeral resolution + redactor
    const resolved = vault.resolveSecretForRuntime({
      secretRef: created.secretRef,
      botId: "bot_ops",
      skillId: "skill_dns",
      approved: true,
    });
    expect(resolved.value).toBe("cf_live_super_secret_token_99887766");
    expect(resolved.redact("Header: Bearer cf_live_super_secret_token_99887766 succeeded")).toBe(
      "Header: Bearer [REDACTED:cloudflare/api-token] succeeded",
    );

    const logs = vault.listAccessLogs(created.id);
    expect(logs.some((l) => l.action === "deny" && !l.allowed)).toBe(true);
    expect(logs.some((l) => l.action === "resolve" && l.allowed)).toBe(true);
    expect(JSON.stringify(logs)).not.toContain("cf_live_super_secret_token_99887766");

    // Passphrase-encrypted export (.botvis-vault.enc)
    const envelope = vault.exportEncrypted("my-strong-migration-passphrase");
    expect(envelope.format).toBe("botvis-vault-enc-v1");
    expect(JSON.stringify(envelope)).not.toContain("cf_live_super_secret_token_99887766");

    // Wrong passphrase rejected on preview
    expect(() =>
      vault.previewImport({
        format: "botvis_vault",
        payload: JSON.stringify(envelope),
        passphrase: "wrong-passphrase",
      }),
    ).toThrow(/wrong passphrase/i);

    // Import into a brand-new Vault on another machine (different master key!)
    const dir2 = makeTempDir("botvis-vault-new-machine-");
    const layout2 = ensureExternalDataDirLayout(resolveExternalDataDir({ cliDataDir: dir2 }));
    const store2 = new BotvisProjectionsStore({
      dbPath: layout2.stateDbPath,
      now: () => FIXED_NOW,
    });
    const vault2 = new SecretVaultService({
      database: store2.database,
      vaultFilePath: layout2.vaultFilePath,
      now: () => FIXED_NOW,
    });

    const preview = vault2.previewImport({
      format: "botvis_vault",
      payload: JSON.stringify(envelope),
      passphrase: "my-strong-migration-passphrase",
      strategy: "skip",
    });
    expect(preview.total).toBe(1);
    expect(preview.conflictCount).toBe(0);

    const applied = vault2.applyImport({
      format: "botvis_vault",
      payload: JSON.stringify(envelope),
      passphrase: "my-strong-migration-passphrase",
      strategy: "skip",
    });
    expect(applied.imported).toBe(1);
    const resolvedOnMachine2 = vault2.resolveSecretForRuntime({
      secretRef: "secret://cloudflare/api-token",
      botId: "bot_ops",
      skillId: "skill_dns",
      approved: true,
    });
    expect(resolvedOnMachine2.value).toBe("cf_live_super_secret_token_99887766");

    // Dotenv import with rename conflict strategy
    const dotenvRes1 = vault2.applyImport({
      format: "dotenv",
      payload: "OPENAI_API_KEY=sk-test-value-one\nDB_PASSWORD=initial-pass",
      strategy: "skip",
    });
    expect(dotenvRes1.imported).toBe(2);

    const dotenvRes2 = vault2.applyImport({
      format: "dotenv",
      payload: "DB_PASSWORD=second-pass",
      strategy: "rename",
    });
    expect(dotenvRes2.renamed).toBe(1);
    expect(dotenvRes2.items[0]?.resolvedKey).toBe("db_password-imported-2");

    store.close();
    store2.close();
  });
});
