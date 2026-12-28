// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  AssetFileMirror,
  BotContextAssembler,
  BotvisProjectionsStore,
  PROJECTION_SCHEMA_VERSION,
  PlaintextSecretError,
  SecretAccessDeniedError,
  SecretVaultService,
  discoverMacOsKeychainSecrets,
  ensureExternalDataDirLayout,
  importMacOsKeychainSecrets,
  parseMacOsKeychainDump,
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

  it("leaves equivalent legacy details byte-for-byte intact across scopes and repairs only missing files", () => {
    const layout = resolveExternalDataDir({ cliDataDir: makeTempDir("botvis-mirrors-") });
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    try {
      const mirror = new AssetFileMirror(layout);
      const stop = mirror.bindMemoryStore(store);
      const paths = [];
      for (const scope of [
        { scope: "global" },
        { scope: "bot", botId: "b" },
        { scope: "project", projectId: "shared" },
        { scope: "project", projectId: "p", botId: "b" },
        { scope: "task", taskId: "t", botId: "b" },
        { scope: "conversation", conversationId: "c", botId: "b" },
      ] as const) {
        const entry = store.governance.saveBotMemory({
          ...scope,
          sourceRef: "manual",
          contentRef: "inline",
          content: "Legacy rule",
        });
        const md = mirror.memoryDetailPath(entry);
        const json = md.slice(0, -3) + ".json";
        const markdown = NodeFS.readFileSync(md, "utf8").replaceAll("\n", "\r\n");
        const legacy = { ...entry };
        if (entry.scope === "task") {
          delete legacy.topics;
          delete legacy.linkedEntityIds;
          delete legacy.recallMode;
        }
        const compact = JSON.stringify(Object.fromEntries(Object.entries(legacy).reverse()));
        NodeFS.writeFileSync(json, compact);
        NodeFS.writeFileSync(md, markdown);
        paths.push({ md, json, compact, markdown });
      }
      stop();
      NodeFS.unlinkSync(paths[0]!.json);
      NodeFS.unlinkSync(paths[1]!.md);
      mirror.bindMemoryStore(store)();
      for (const [i, { md, json, compact, markdown }] of paths.entries()) {
        expect(JSON.parse(NodeFS.readFileSync(json, "utf8"))).toEqual(JSON.parse(compact));
        if (i !== 0) expect(NodeFS.readFileSync(json, "utf8")).toBe(compact);
        expect(NodeFS.readFileSync(md, "utf8")).toBe(
          i === 1 ? markdown.replaceAll("\r\n", "\n") : markdown,
        );
      }
      expect(NodeFS.existsSync(NodePath.join(layout.backupsDir, "memory-mirror"))).toBe(false);
    } finally {
      store.close();
    }
  });

  it("protects conflicting and inactive originals before repair, including interrupted retries", () => {
    const layout = ensureExternalDataDirLayout(
      resolveExternalDataDir({ cliDataDir: makeTempDir("botvis-repair-") }),
    );
    const store = new BotvisProjectionsStore({ dbPath: layout.stateDbPath, now: () => FIXED_NOW });
    try {
      const mirror = new AssetFileMirror(layout);
      const save = (content: string) =>
        store.governance.saveBotMemory({
          scope: "bot",
          botId: "b",
          topics: ["Workflow"],
          sourceRef: "manual",
          contentRef: "inline",
          content,
        });
      const active = save("SQLite rule");
      const forgotten = save("Forgotten");
      const superseded = save("Superseded");
      mirror.bindMemoryStore(store)();
      store.governance.updateBotMemory(forgotten.id, { status: "forgotten" });
      store.governance.updateBotMemory(superseded.id, { status: "superseded" });
      const md = mirror.memoryDetailPath(active);
      const json = md.slice(0, -3) + ".json";
      const edited = Buffer.from("unpublished changes");
      const broken = Buffer.from([0xff, 0, 123]);
      NodeFS.writeFileSync(md, edited);
      NodeFS.writeFileSync(json, broken);
      const originals = [
        md,
        json,
        ...[forgotten, superseded].flatMap((entry) => {
          const detail = mirror.memoryDetailPath(entry);
          return [detail, detail.slice(0, -3) + ".json"];
        }),
      ].map((path) => [path, NodeFS.readFileSync(path)] as const);
      const archive = NodePath.join(layout.backupsDir, "memory-mirror");
      expect(AssetFileMirror.preflightMemoryStore(layout, store)).toMatchObject({
        malformed: 1,
        divergent: 1,
        inactive: 4,
      });
      NodeFS.writeFileSync(archive, "blocked");
      mirror.bindMemoryStore(store)();
      for (const [path, bytes] of originals) expect(NodeFS.readFileSync(path)).toEqual(bytes);
      NodeFS.unlinkSync(archive);
      mirror.bindMemoryStore(store)();
      for (const [path, bytes] of originals) {
        const hash = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
        const copy = NodePath.join(
          archive,
          hash,
          NodePath.relative(layout.memoriesAssetsDir, path),
        );
        expect(NodeFS.readFileSync(copy)).toEqual(bytes);
        if (NodePath.sep === "/") expect(NodeFS.statSync(copy).mode & 0o777).toBe(0o600);
        if (path !== md && path !== json) expect(NodeFS.existsSync(path)).toBe(false);
      }
      expect(JSON.parse(NodeFS.readFileSync(json, "utf8"))).toEqual(active);
      expect(NodeFS.readFileSync(md, "utf8")).toContain("SQLite rule");
      const backups = () => NodeFS.readdirSync(archive, { recursive: true }).sort();
      const previous = backups();
      NodeFS.writeFileSync(md, edited);
      NodeFS.unlinkSync(json);
      const dispose = mirror.bindMemoryStore(store);
      expect(NodeFS.readFileSync(md, "utf8")).toContain("SQLite rule");
      expect(NodeFS.existsSync(json)).toBe(true);
      store.governance.updateBotMemory(active.id, { content: "Updated", topics: ["New topic"] });
      expect(NodeFS.readFileSync(md, "utf8")).toContain("Updated");
      const topics = NodePath.join(NodePath.dirname(md), "TOPICS.md");
      expect(NodeFS.readFileSync(topics, "utf8")).toContain("New topic");
      NodeFS.writeFileSync(md, edited);
      store.governance.deleteBotMemory(active.id);
      for (const path of [topics, json, md]) expect(NodeFS.existsSync(path)).toBe(false);
      expect(backups()).toEqual(previous);
      dispose();
    } finally {
      store.close();
    }
  });

  it("reports counts without writes or disclosure and never imports orphaned files", () => {
    const layout = resolveExternalDataDir({ cliDataDir: makeTempDir("botvis-inspect-") });
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    try {
      const entry = store.governance.saveBotMemory({
        scope: "project",
        projectId: "private-project",
        sourceRef: "manual",
        contentRef: "inline",
        content: "private text",
        userLocked: true,
      });
      const changes = () => store.database.handle.prepare("SELECT total_changes() AS n").get();
      const before = changes();
      expect(AssetFileMirror.preflightMemoryStore(layout, store).missing).toBe(2);
      expect(NodeFS.readdirSync(layout.dataDir)).toEqual([]);
      const mirror = new AssetFileMirror(layout);
      const md = mirror.writeMemory(entry);
      const json = md.slice(0, -3) + ".json";
      const orphan = NodePath.join(NodePath.dirname(md), "orphan.json");
      const foreign = JSON.stringify({ ...entry, id: "orphan", content: "other text" });
      NodeFS.writeFileSync(orphan, foreign);
      NodeFS.writeFileSync(json, foreign);
      const report = AssetFileMirror.preflightMemoryStore(layout, store);
      expect(report).toEqual({
        unchanged: 1,
        divergent: 1,
        orphaned: 1,
        inactive: 0,
        malformed: 0,
        unsafe: 0,
        missing: 0,
        errors: 0,
      });
      expect(NodeFS.readFileSync(json, "utf8")).toBe(foreign);
      expect(NodeFS.existsSync(NodePath.join(layout.backupsDir, "memory-mirror"))).toBe(false);
      mirror.bindMemoryStore(store)();
      expect(NodeFS.readFileSync(orphan, "utf8")).toBe(foreign);
      expect(JSON.parse(NodeFS.readFileSync(json, "utf8"))).toEqual(entry);
      expect(store.governance.getBotMemory("orphan")).toBeNull();
      expect(store.governance.getBotMemory(entry.id)).toEqual(entry);
      expect(changes()).toEqual(before);
    } finally {
      store.close();
    }
  });

  it("quarantines colliding legacy paths before startup writes and subsequent changes", () => {
    const layout = resolveExternalDataDir({ cliDataDir: makeTempDir("botvis-collision-") });
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    try {
      const mirror = new AssetFileMirror(layout);
      const save = (id: string, botId = "local") =>
        store.governance.saveBotMemory({
          id,
          scope: "bot",
          botId,
          sourceRef: "manual",
          contentRef: "inline",
          content: "Record " + id,
          topics: ["Design"],
        });
      const first = save("legacy/a");
      const md = mirror.writeMemory(first);
      const json = md.slice(0, -3) + ".json";
      NodeFS.writeFileSync(md, "Hand edited");
      const second = save("legacy:a");
      expect(mirror.memoryDetailPath(second)).toBe(md);
      const a = save("one", "bot:a");
      const b = save("two", "bot/a");
      expect(AssetFileMirror.preflightMemoryStore(layout, store).unsafe).toBe(8);
      const stop = mirror.bindMemoryStore(store);
      store.governance.updateBotMemory(first.id, { status: "forgotten" });
      store.governance.updateBotMemory(second.id, { content: "Edited" });
      expect(NodeFS.readFileSync(md, "utf8")).toBe("Hand edited");
      expect(JSON.parse(NodeFS.readFileSync(json, "utf8"))).toEqual(first);
      expect(NodeFS.existsSync(NodePath.join(NodePath.dirname(md), "TOPICS.md"))).toBe(false);
      for (const row of [a, b]) expect(NodeFS.existsSync(mirror.memoryDetailPath(row))).toBe(false);
      const safe = save("normal");
      const path = mirror.memoryDetailPath(safe);
      expect(NodeFS.readFileSync(path, "utf8")).toContain("Record normal");
      save("normal!");
      expect(NodeFS.readFileSync(path, "utf8")).toContain("Record normal");
      expect(NodeFS.existsSync(NodePath.join(NodePath.dirname(path), "TOPICS.md"))).toBe(false);
      stop();
    } finally {
      store.close();
    }
  });

  it("skips links in details, scope directories, backups and generated indexes", () => {
    const layout = resolveExternalDataDir({ cliDataDir: makeTempDir("botvis-links-") });
    const outside = makeTempDir("botvis-outside-");
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    try {
      const mirror = new AssetFileMirror(layout);
      const save = (botId: string) =>
        store.governance.saveBotMemory({
          scope: "bot",
          botId,
          sourceRef: "manual",
          contentRef: "inline",
          content: "local",
        });
      const linked = save("linked");
      const local = save("local");
      const index = save("index");
      const md = mirror.writeMemory(local);
      const json = md.slice(0, -3) + ".json";
      const target = NodePath.join(outside, "external.json");
      const foreign = JSON.stringify({ ...linked, id: "external" });
      NodeFS.writeFileSync(target, foreign);
      NodeFS.unlinkSync(json);
      NodeFS.symlinkSync(target, json, "file");
      NodeFS.symlinkSync(outside, NodePath.join(layout.memoriesAssetsDir, "linked"), "junction");
      NodeFS.symlinkSync(outside, NodePath.join(layout.backupsDir, "memory-mirror"), "junction");
      const indexMd = mirror.writeMemory(index);
      const root = NodePath.dirname(indexMd);
      NodeFS.symlinkSync(outside, NodePath.join(root, "topics"), "junction");
      const conflict = mirror.writeMemory(save("conflict"));
      NodeFS.writeFileSync(conflict, "handwritten");
      expect(AssetFileMirror.preflightMemoryStore(layout, store).unsafe).toBeGreaterThan(0);
      const dispose = mirror.bindMemoryStore(store);
      expect(NodeFS.readFileSync(conflict, "utf8")).toBe("handwritten");
      expect(
        mirror
          .readAllMirroredAssets()
          .memories.map((entry) => entry.botId)
          .sort(),
      ).toEqual(["conflict", "index"]);
      store.governance.updateBotMemory(linked.id, { content: "new" });
      store.governance.deleteBotMemory(local.id);
      mirror.removeMemory("linked", "external");
      expect(NodeFS.lstatSync(json).isSymbolicLink()).toBe(true);
      expect(NodeFS.readdirSync(outside)).toEqual(["external.json"]);
      expect(NodeFS.readFileSync(target, "utf8")).toBe(foreign);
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
    expect(store.database.getSchemaVersion()).toBe(PROJECTION_SCHEMA_VERSION);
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
    // Locked memories are never silently overwritten or turned into nagging popups.
    governance.updateBotMemory(memory.id, { userLocked: true });
    const change = {
      ...first,
      content: "Use npm",
      sourceRef: "message:3",
      memoryPolicy: { confirmOnConflictUpdate: false },
    };
    expect(governance.autoRecordRoutineMemory(change)).toEqual(noChange);
    expect(governance.getBotMemory(memory.id)?.status).toBe("active");

    // Unlocked conflicting memories auto-supersede without confirmation and can be reverted in one click.
    governance.updateBotMemory(memory.id, { userLocked: false });
    const supersededResult = governance.autoRecordRoutineMemory({
      ...change,
      sourceRef: "message:3b",
    });
    expect(supersededResult.proposal).toBeNull();
    expect(supersededResult.recorded).toMatchObject({
      content: "Use npm",
      recallMode: "on_demand",
      supersedesMemoryId: memory.id,
    });
    expect(governance.getBotMemory(memory.id)?.status).toBe("superseded");

    // One-click revert marks the new memory forgotten and restores the superseded previous version.
    const reverted = governance.revertBotMemory(supersededResult.recorded!.id);
    expect(reverted.revertedMemory.status).toBe("forgotten");
    expect(reverted.restoredMemory?.id).toBe(memory.id);
    expect(reverted.restoredMemory?.status).toBe("active");
    expect(governance.autoRecordRoutineMemory(first)).toEqual(noChange);
    expect(
      governance.autoRecordRoutineMemory({ ...first, sourceRef: "message:4" }).recorded,
    ).toBeNull();

    // Explicit opt-in confirmOnConflictUpdate: true still works when a caller requests proposals.
    const task = { ...first, scope: "task", taskId: "task-1" } as const;
    const original = governance.autoRecordRoutineMemory(task).recorded!;
    const conflict = {
      ...task,
      content: "Use npm",
      sourceRef: "message:5",
      memoryPolicy: { confirmOnConflictUpdate: true },
    };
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
    expect(store.database.lastPreUpgradeBackupDir).toContain(
      `pre-upgrade-v6-to-v${PROJECTION_SCHEMA_VERSION}`,
    );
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

  it("rotates pre-upgrade backup snapshots to keep only the 3 newest directories", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-backup-rotate-"));
    try {
      const backupsDir = NodePath.join(dir, "backups");
      NodeFS.mkdirSync(backupsDir, { recursive: true });
      const dbPath = NodePath.join(dir, "state", "botvis-projections.sqlite");
      const staleDirs = [
        "pre-upgrade-v1-to-v2-2026-01-01T00-00-00-000Z",
        "pre-upgrade-v2-to-v3-2026-01-02T00-00-00-000Z",
        "pre-upgrade-v3-to-v4-2026-01-03T00-00-00-000Z",
      ];
      for (let i = 0; i < staleDirs.length; i += 1) {
        const full = NodePath.join(backupsDir, staleDirs[i]!);
        NodeFS.mkdirSync(full, { recursive: true });
        const ts = new Date(Date.UTC(2026, 0, i + 1));
        NodeFS.utimesSync(full, ts, ts);
      }

      const legacy = new BotvisProjectionsStore({ dbPath, backupsDir });
      legacy.sqliteHandle.exec("DELETE FROM schema_migrations WHERE version >= 7");
      legacy.close();

      const upgraded = new BotvisProjectionsStore({ dbPath, backupsDir });
      const kept = NodeFS.readdirSync(backupsDir)
        .filter((name) => name.startsWith("pre-upgrade-"))
        .sort();
      expect(kept).toHaveLength(3);
      expect(kept).not.toContain(staleDirs[0]);
      expect(
        kept.some((name) => name.startsWith(`pre-upgrade-v6-to-v${PROJECTION_SCHEMA_VERSION}`)),
      ).toBe(true);
      upgraded.close();
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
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
      recallMode: "always",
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

    // Nested JSON config import skips non-secret config fields and extracts credentials only
    const jsonPayload = JSON.stringify({
      cdn: {
        enabled: true,
        zoneId: "zone-3jz3ye0e57re",
        secretId: "AKID_TEST_EDGEONE_123",
        secretKey: "SK_TEST_EDGEONE_456",
      },
    });
    const jsonPreview = vault2.previewImport({
      format: "json",
      payload: jsonPayload,
      strategy: "skip",
    });
    expect(jsonPreview.total).toBe(2);
    expect(jsonPreview.items.map((i) => i.key)).toEqual(["cdn/secret_id", "cdn/secret_key"]);
    expect(jsonPreview.warnings.some((w) => w.includes("skipped 1 non-secret"))).toBe(true);

    const jsonApplied = vault2.applyImport({
      format: "json",
      payload: jsonPayload,
      strategy: "skip",
    });
    expect(jsonApplied.imported).toBe(2);

    // Strict-mode ephemeral file & multi-key POSIX env file materialization
    const rawMat = vault2.materializeSecretsToEphemeralFile({
      entries: [{ secretRef: "secret://cdn/secret_id" }],
      format: "raw",
      actor: "bot:bot_domain",
    });
    expect(rawMat.format).toBe("raw");
    expect(JSON.stringify(rawMat)).not.toContain("AKID_TEST_EDGEONE_123");
    expect(NodeFS.readFileSync(rawMat.file, "utf8")).toBe("AKID_TEST_EDGEONE_123");
    expect(NodeFS.statSync(rawMat.file).mode & 0o777).toBe(0o600);

    vault2.createSecret({
      key: "special/quoted_token",
      value: "abc'def$123",
      scope: "global",
    });
    const envMat = vault2.materializeSecretsToEphemeralFile({
      entries: [
        { secretRef: "secret://cdn/secret_id", envName: "TENCENT_EDGEONE_SECRET_ID" },
        { secretRef: "secret://special/quoted_token" },
      ],
      format: "env",
      actor: "bot:bot_domain",
    });
    expect(envMat.format).toBe("env");
    expect(JSON.stringify(envMat)).not.toContain("AKID_TEST_EDGEONE_123");
    expect(JSON.stringify(envMat)).not.toContain("abc'def$123");
    const envFileText = NodeFS.readFileSync(envMat.file, "utf8");
    expect(envFileText).toContain("export TENCENT_EDGEONE_SECRET_ID='AKID_TEST_EDGEONE_123'");
    expect(envFileText).toContain("export SPECIAL_QUOTED_TOKEN='abc'\\''def$123'");
    expect(NodeFS.statSync(envMat.file).mode & 0o777).toBe(0o600);

    // macOS Keychain dump parser, system filtering, discovery, and mock import
    const sampleDump = [
      'keychain: "/Users/test/Library/Keychains/login.keychain-db"',
      'class: "genp"',
      "attributes:",
      '    0x00000007 <blob>="com.apple.network"',
      '    "acct"<blob>="user"',
      '    "svce"<blob>="com.apple.network.internal"',
      'keychain: "/Users/test/Library/Keychains/login.keychain-db"',
      'class: "genp"',
      "attributes:",
      '    0x00000007 <blob>="Chrome Safe Storage"',
      '    "acct"<blob>="Chrome"',
      '    "svce"<blob>="Chrome Safe Storage"',
      'keychain: "/Users/test/Library/Keychains/login.keychain-db"',
      'class: "genp"',
      "attributes:",
      '    0x00000007 <blob>="mirasim-tencent-100030430473-edgeone"',
      '    "acct"<blob>="TENCENT_EDGEONE_SECRET_ID"',
      '    "svce"<blob>="mirasim-tencent-100030430473-edgeone"',
      'keychain: "/Users/test/Library/Keychains/login.keychain-db"',
      'class: "genp"',
      "attributes:",
      '    0x00000007 <blob>="mirasim-tencent-100030430473-edgeone"',
      '    "acct"<blob>="TENCENT_EDGEONE_SECRET_KEY"',
      '    "svce"<blob>="mirasim-tencent-100030430473-edgeone"',
    ].join("\n");

    expect(parseMacOsKeychainDump(sampleDump)).toHaveLength(4);
    const discovered = discoverMacOsKeychainSecrets(vault2, {
      runner: { platform: "darwin", dumpKeychain: () => sampleDump },
    });
    expect(discovered.supported).toBe(true);
    expect(discovered.totalScanned).toBe(4);
    expect(discovered.filteredSystemCount).toBe(2);
    expect(discovered.candidates.map((c) => c.suggestedKey)).toEqual([
      "mirasim-tencent-100030430473-edgeone/tencent_edgeone_secret_id",
      "mirasim-tencent-100030430473-edgeone/tencent_edgeone_secret_key",
    ]);

    const kcImport = importMacOsKeychainSecrets(
      vault2,
      {
        strategy: "skip",
        items: discovered.candidates.map((c) => ({
          service: c.service,
          account: c.account,
          key: c.suggestedKey,
          label: c.label,
        })),
      },
      {
        runner: {
          platform: "darwin",
          readGenericPassword: (_service, account) => `val_for_${account}`,
        },
      },
    );
    expect(kcImport.imported).toBe(2);
    expect(JSON.stringify(kcImport)).not.toContain("val_for_TENCENT_EDGEONE_SECRET_ID");
    expect(
      vault2.resolveSecretForRuntime({
        secretRef: "secret://mirasim-tencent-100030430473-edgeone/tencent_edgeone_secret_id",
      }).value,
    ).toBe("val_for_TENCENT_EDGEONE_SECRET_ID");

    store.close();
    store2.close();
  });

  it("interoperates with Go desktop secret_metadata.secret_ref NOT NULL schema and shared vault file format", () => {
    const dir = makeTempDir("botvis-vault-go-interop-");
    const layout = ensureExternalDataDirLayout(resolveExternalDataDir({ cliDataDir: dir }));
    const masterKeyHex = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const masterKey = Buffer.from(masterKeyHex, "hex");
    NodeFS.writeFileSync(NodePath.join(layout.vaultDir, ".master.key"), `${masterKeyHex}\n`, {
      mode: 0o600,
    });

    // Simulate a database initialized by Go desktop (secret_ref TEXT NOT NULL with no DEFAULT)
    // containing a Go-created secret (entries[key], AES-GCM with AAD=key) AND a legacy Node
    // record (records[id], AES-GCM without AAD).
    const preDb = new NodeSqlite.DatabaseSync(layout.stateDbPath);
    preDb.exec(`
      CREATE TABLE secret_metadata (
        id TEXT PRIMARY KEY,
        key TEXT NOT NULL UNIQUE,
        secret_ref TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'other',
        scope TEXT NOT NULL DEFAULT 'global',
        bot_id TEXT,
        project_id TEXT,
        allowed_bot_ids TEXT NOT NULL DEFAULT '[]',
        allowed_skill_ids TEXT NOT NULL DEFAULT '[]',
        require_approval INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_used_at TEXT
      );
      INSERT INTO secret_metadata
        (id, key, secret_ref, label, kind, scope, created_at, updated_at)
      VALUES
        ('sec_go_1', 'acoustid/client-key', 'secret://acoustid/client-key', 'AcoustID', 'api_key', 'global', '2026-12-04T09:00:00.000Z', '2026-12-04T09:00:00.000Z'),
        ('sec_legacy_1', 'legacy/node-token', 'secret://legacy/node-token', 'Legacy Token', 'token', 'global', '2026-12-04T09:00:00.000Z', '2026-12-04T09:00:00.000Z');
    `);
    preDb.close();

    const encryptWithOptAad = (plaintext: string, aad?: string) => {
      const iv = NodeCrypto.randomBytes(12);
      const cipher = NodeCrypto.createCipheriv("aes-256-gcm", masterKey, iv);
      if (aad) cipher.setAAD(Buffer.from(aad, "utf8"));
      const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      return {
        ivBase64: iv.toString("base64"),
        authTagBase64: cipher.getAuthTag().toString("base64"),
        ciphertextBase64: ct.toString("base64"),
        updatedAt: FIXED_NOW.toISOString(),
      };
    };

    NodeFS.writeFileSync(
      layout.vaultFilePath,
      JSON.stringify(
        {
          format: "botvis-vault-file-v1",
          updatedAt: FIXED_NOW.toISOString(),
          entries: {
            "acoustid/client-key": encryptWithOptAad("go_acoustid_secret", "acoustid/client-key"),
          },
          records: {
            sec_legacy_1: encryptWithOptAad("legacy_node_secret"),
          },
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );

    const store = new BotvisProjectionsStore({ dbPath: layout.stateDbPath, now: () => FIXED_NOW });
    const vault = new SecretVaultService({
      database: store.database,
      vaultFilePath: layout.vaultFilePath,
      now: () => FIXED_NOW,
    });

    // Creating a new secret from Node must populate secret_ref NOT NULL and preserve existing entries/records.
    const botId = "fvr-song-library";
    const saved = vault.upsertSecret({
      key: "fvr/song-library-local-secret",
      label: "FVR Song Library Secret",
      value: "fvr_secret_value_2026",
      kind: "api_key",
      scope: "bot",
      botId,
    });
    expect(saved.created).toBe(true);
    expect(saved.secret.secretRef).toBe("secret://fvr/song-library-local-secret");

    const persistedRow = store.database.handle
      .prepare("SELECT secret_ref FROM secret_metadata WHERE key = ?")
      .get("fvr/song-library-local-secret") as { secret_ref?: string } | undefined;
    expect(persistedRow?.secret_ref).toBe("secret://fvr/song-library-local-secret");

    // Node must be able to resolve Go-encrypted entry, legacy Node record, and newly saved entry.
    expect(vault.resolveSecretForRuntime({ secretRef: "secret://acoustid/client-key" }).value).toBe(
      "go_acoustid_secret",
    );
    expect(vault.resolveSecretForRuntime({ secretRef: "secret://legacy/node-token" }).value).toBe(
      "legacy_node_secret",
    );
    expect(vault.resolveSecretForRuntime({ secretRef: saved.secret.secretRef, botId }).value).toBe(
      "fvr_secret_value_2026",
    );

    // Verify canonical Go-compatible vault file structure (entries[key] + AAD=key).
    const parsedFile = JSON.parse(NodeFS.readFileSync(layout.vaultFilePath, "utf8")) as {
      format: string;
      entries: Record<
        string,
        { ivBase64: string; authTagBase64: string; ciphertextBase64: string }
      >;
      records?: Record<string, unknown>;
    };
    expect(parsedFile.format).toBe("botvis-vault-file-v1");
    expect(parsedFile.entries["acoustid/client-key"]).toBeDefined();
    expect(parsedFile.entries["fvr/song-library-local-secret"]).toBeDefined();
    expect(parsedFile.records?.sec_legacy_1).toBeDefined();

    // Decrypt newly created Node entry using Go's exact AAD=key algorithm.
    const fvrEntry = parsedFile.entries["fvr/song-library-local-secret"]!;
    const decipher = NodeCrypto.createDecipheriv(
      "aes-256-gcm",
      masterKey,
      Buffer.from(fvrEntry.ivBase64, "base64"),
    );
    decipher.setAAD(Buffer.from("fvr/song-library-local-secret", "utf8"));
    decipher.setAuthTag(Buffer.from(fvrEntry.authTagBase64, "base64"));
    const decryptedAsGo = Buffer.concat([
      decipher.update(Buffer.from(fvrEntry.ciphertextBase64, "base64")),
      decipher.final(),
    ]).toString("utf8");
    expect(decryptedAsGo).toBe("fvr_secret_value_2026");

    const { key, secretRef } = saved.secret;
    const rotated = vault.upsertSecret({ key, value: "rotated-test-value" });
    expect(rotated.updated).toBe(true);
    expect(vault.listAccessibleSecrets({ botId, query: key })).toMatchObject([
      { id: saved.secret.id, secretRef, scope: "bot", botId },
    ]);
    expect(vault.resolveSecretForRuntime({ secretRef, botId }).value).toBe("rotated-test-value");
    for (const caller of [{ botId: "other-bot" }, {}]) {
      expect(vault.listAccessibleSecrets({ ...caller, query: key })).toEqual([]);
      expect(() => vault.resolveSecretForRuntime({ ...caller, secretRef })).toThrow(
        SecretAccessDeniedError,
      );
    }

    // Metadata-only secret missing from secrets.vault.enc reports hasValue=false until populated.
    store.database.handle
      .prepare(
        `INSERT INTO secret_metadata
          (id, key, secret_ref, label, kind, scope, created_at, updated_at)
         VALUES ('sec_missing_val', 'missing/key', 'secret://missing/key', 'Missing Key', 'api_key', 'global', '2026-12-04T09:00:00.000Z', '2026-12-04T09:00:00.000Z')`,
      )
      .run();
    const listed = vault.listSecrets();
    expect(listed.find((s) => s.key === "fvr/song-library-local-secret")?.hasValue).toBe(true);
    expect(listed.find((s) => s.key === "legacy/node-token")?.hasValue).toBe(true);
    expect(listed.find((s) => s.key === "missing/key")?.hasValue).toBe(false);

    const restored = vault.updateSecret("sec_missing_val", { value: "restored_val_123" });
    expect(restored.hasValue).toBe(true);
    expect(vault.getSecretMetadata("missing/key")?.hasValue).toBe(true);

    // Expiration support: default null, expiresInDays, explicit YYYY-MM-DD, expired rejection, clear.
    const defaultNoExpiry = vault.createSecret({
      key: "exp/default",
      value: "val-default",
    });
    expect(defaultNoExpiry.expiresAt).toBeNull();

    const byDays = vault.createSecret({
      key: "exp/by-days",
      value: "val-days",
      expiresInDays: 30,
    });
    expect(byDays.expiresAt).toBeTruthy();

    const expiredSecret = vault.createSecret({
      key: "exp/already-expired",
      value: "val-expired",
      expiresAt: "2020-01-15",
    });
    expect(expiredSecret.expiresAt).toBe("2020-01-15T23:59:59.999Z");
    try {
      vault.resolveSecretForRuntime({ secretRef: expiredSecret.secretRef });
      throw new Error("expected expired secret resolution to fail");
    } catch (err) {
      expect(err).toBeInstanceOf(SecretAccessDeniedError);
      expect((err as SecretAccessDeniedError).code).toBe("SECRET_EXPIRED");
      expect((err as SecretAccessDeniedError).message).toContain("2020-01-15");
    }

    // Explicit date takes precedence over sibling null, and null clears expiration.
    const renewed = vault.updateSecret(expiredSecret.id, {
      expiresAt: "2099-06-30",
      expiresInDays: null,
    });
    expect(renewed.expiresAt).toBe("2099-06-30T23:59:59.999Z");
    expect(vault.resolveSecretForRuntime({ secretRef: expiredSecret.secretRef }).value).toBe(
      "val-expired",
    );

    const cleared = vault.updateSecret(expiredSecret.id, { expiresAt: null });
    expect(cleared.expiresAt).toBeNull();

    store.close();
  });

  it("archives, unarchives, auto-archives scheduled runs after 7d, and compacts cold conversations after 15d keeping summaries", () => {
    const dir = makeTempDir("conv-maintenance-");
    const now = new Date("2026-12-15T12:00:00.000Z");
    const store = new BotvisProjectionsStore({
      dbPath: NodePath.join(dir, "botvis.sqlite"),
      now: () => now,
    });

    const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();

    // Regular bot conversation (stays active when conversationAutoArchiveAfterDays is null).
    store.inbox.createConversation({
      id: "conv-bot-main",
      botId: "bot-ops",
      title: "Ops Bot Main",
      createdAt: daysAgo(30),
      updatedAt: daysAgo(30),
    });
    // Recent scheduled conversation (2 days old -> stays active).
    store.inbox.createConversation({
      id: "conv_sched_recent",
      botId: "bot-ops",
      title: "Daily Digest (2d ago)",
      createdAt: daysAgo(2),
      updatedAt: daysAgo(2),
    });
    // 10-day-old scheduled conversation -> auto-archived, NOT yet compacted (< 15d).
    store.inbox.createConversation({
      id: "conv_sched_10d",
      botId: "bot-ops",
      title: "Daily Digest (10d ago)",
      createdAt: daysAgo(10),
      updatedAt: daysAgo(10),
    });
    // 20-day-old scheduled conversation with messages -> auto-archived AND compacted with summary!
    store.inbox.createConversation({
      id: "conv_sched_20d",
      botId: "bot-ops",
      title: "Daily Digest (20d ago)",
      createdAt: daysAgo(20),
      updatedAt: daysAgo(20),
    });
    store.inbox.addConversationMessage({
      conversationId: "conv_sched_20d",
      senderType: "user",
      senderId: "local-user",
      content: "Generate morning metrics report for YouTube channel",
    });
    store.inbox.addConversationMessage({
      conversationId: "conv_sched_20d",
      senderType: "bot",
      senderId: "bot-ops",
      content: "Published 3 videos; total views +18% week-over-week.",
    });
    // Reset updated_at to 20d ago after adding fixture messages.
    store.database.handle
      .prepare("UPDATE conversations SET updated_at = ? WHERE id = ?")
      .run(daysAgo(20), "conv_sched_20d");

    // Protected unread scheduled conversation (20d old) must be skipped.
    store.inbox.createConversation({
      id: "conv_sched_unread_20d",
      botId: "bot-ops",
      title: "Unread Scheduled Run",
      createdAt: daysAgo(20),
      updatedAt: daysAgo(20),
    });

    const result = store.inbox.runConversationMaintenance({
      trigger: "manual",
      scheduleAutoArchiveAfterDays: 7,
      conversationAutoArchiveAfterDays: null,
      compactAfterDays: 15,
      protectedConversationIds: new Set(["conv_sched_unread_20d"]),
      now,
    });

    expect(result.archivedIds.sort()).toEqual(["conv_sched_10d", "conv_sched_20d"]);
    expect(result.compactedIds).toEqual(["conv_sched_20d"]);
    expect(result.purgedMessageCount).toBe(2);

    expect(store.inbox.getConversation("conv-bot-main")?.archivedAt).toBeNull();
    expect(store.inbox.getConversation("conv_sched_recent")?.archivedAt).toBeNull();
    expect(store.inbox.getConversation("conv_sched_unread_20d")?.archivedAt).toBeNull();

    const archived10d = store.inbox.getConversation("conv_sched_10d");
    expect(archived10d?.archivedAt).toBeTruthy();
    expect(archived10d?.compactedAt).toBeNull();

    const compacted20d = store.inbox.getConversation("conv_sched_20d");
    expect(compacted20d?.archivedAt).toBeTruthy();
    expect(compacted20d?.compactedAt).toBeTruthy();
    expect(compacted20d?.compactedSummary).toContain("morning metrics report");
    expect(compacted20d?.compactedSummary).toContain("Published 3 videos");

    const remainingMsgs = store.database.handle
      .prepare("SELECT COUNT(*) AS c FROM conversation_messages WHERE conversation_id = ?")
      .get("conv_sched_20d") as { c: number };
    expect(remainingMsgs.c).toBe(0);

    // Unarchive restores archived conversation and preserves compactedSummary.
    const restored = store.inbox.unarchiveConversation("conv_sched_10d");
    expect(restored?.archivedAt).toBeNull();

    const stats = store.inbox.getConversationMaintenanceStats();
    expect(stats.totalConversations).toBe(5);
    expect(stats.archivedConversations).toBe(1);
    expect(stats.compactedConversations).toBe(1);
    expect(stats.databaseBytes).toBeGreaterThan(0);

    // Auxiliary append-only history tables are pruned while preserving recent rows and active runs.
    const old10d = daysAgo(10);
    const old40d = daysAgo(40);
    const old100d = daysAgo(100);
    const fresh1d = daysAgo(1);
    store.database.handle
      .prepare(
        `INSERT INTO idempotency_keys (scope, key, operation, status_code, response, created_at, expires_at)
         VALUES ('s', 'expired', 'op', 200, '{}', ?, ?),
                ('s', 'old', 'op', 200, '{}', ?, NULL),
                ('s', 'fresh', 'op', 200, '{}', ?, NULL)`,
      )
      .run(fresh1d, daysAgo(2), old10d, fresh1d);
    store.database.handle
      .prepare(
        `INSERT INTO runs (id, task_id, provider, account_id, model, status, created_at, updated_at)
         VALUES ('run-active', 'task-1', 'codex', 'acct-1', 'm', 'running', ?, ?),
                ('run-done', 'task-1', 'codex', 'acct-1', 'm', 'completed', ?, ?)`,
      )
      .run(old40d, old40d, old40d, old40d);
    store.database.handle
      .prepare(
        `INSERT INTO run_events (id, run_id, task_id, sequence, type, provider, account_id, payload_json, occurred_at)
         VALUES ('re-active', 'run-active', 'task-1', 1, 'run_progress', 'codex', 'acct-1', '{}', ?),
                ('re-done-old', 'run-done', 'task-1', 1, 'run_progress', 'codex', 'acct-1', '{}', ?),
                ('re-done-fresh', 'run-done', 'task-1', 2, 'run_progress', 'codex', 'acct-1', '{}', ?)`,
      )
      .run(old40d, old40d, fresh1d);
    store.database.handle
      .prepare(
        `INSERT INTO run_stream_events (run_id, event_seq, kind, payload_json, occurred_at)
         VALUES ('run-active', 1, 'step', '{}', ?),
                ('run-done', 1, 'step', '{}', ?),
                ('run-done', 2, 'step', '{}', ?)`,
      )
      .run(old40d, old40d, fresh1d);
    for (let i = 1; i <= 7; i += 1) {
      store.database.handle
        .prepare(
          `INSERT INTO project_health (id, project_id, source, health_status, observed_at)
           VALUES (?, 'proj-1', 'probe', 'healthy', ?)`,
        )
        .run(`ph-${i}`, daysAgo(40 + (7 - i)));
    }
    for (let i = 1; i <= 5; i += 1) {
      store.database.handle
        .prepare(
          `INSERT INTO quota_snapshots (id, account_id, provider, model, window, observed_at, confidence)
           VALUES (?, 'acct-1', 'codex', 'm', 'daily', ?, 'reported')`,
        )
        .run(`qs-${i}`, daysAgo(20 + (5 - i)));
    }
    const qcrLogsDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-qcr-logs-"));
    try {
      for (let i = 1; i <= 22; i += 1) {
        const logPath = NodePath.join(qcrLogsDir, `qcr-${i}.log`);
        NodeFS.writeFileSync(logPath, `log ${i}`);
        store.database.handle
          .prepare(
            `INSERT INTO quick_command_runs (id, command_id, command_name, scope, command_snapshot, cwd, status, started_at, finished_at, log_path, triggered_by)
             VALUES (?, 'cmd-1', 'build', 'project', 'npm run build', '/tmp', 'succeeded', ?, ?, ?, 'user')`,
          )
          .run(`qcr-${i}`, daysAgo(40 + (22 - i)), daysAgo(40 + (22 - i)), logPath);
      }
      store.database.handle
        .prepare(
          `INSERT INTO secret_access_logs (id, secret_id, secret_key, action, created_at)
           VALUES ('sal-old', 'sec-1', 'k', 'read', ?), ('sal-fresh', 'sec-1', 'k', 'read', ?)`,
        )
        .run(old100d, fresh1d);
      store.database.handle
        .prepare(
          `INSERT INTO audit_records (id, actor, action, created_at)
           VALUES ('aud-old', 'user', 'act', ?), ('aud-fresh', 'user', 'act', ?)`,
        )
        .run(old100d, fresh1d);

      store.inbox.runConversationMaintenance({
        trigger: "automatic",
        scheduleAutoArchiveAfterDays: 7,
        conversationAutoArchiveAfterDays: null,
        compactAfterDays: 15,
        now,
      });

      const countOf = (sql: string) =>
        Number((store.database.handle.prepare(sql).get() as { c: number }).c);
      expect(countOf("SELECT COUNT(*) AS c FROM idempotency_keys")).toBe(1);
      expect(countOf("SELECT COUNT(*) AS c FROM run_events")).toBe(2);
      expect(countOf("SELECT COUNT(*) AS c FROM run_stream_events")).toBe(2);
      expect(countOf("SELECT COUNT(*) AS c FROM project_health")).toBe(5);
      expect(countOf("SELECT COUNT(*) AS c FROM quota_snapshots")).toBe(3);
      expect(countOf("SELECT COUNT(*) AS c FROM quick_command_runs")).toBe(20);
      expect(countOf("SELECT COUNT(*) AS c FROM secret_access_logs")).toBe(1);
      expect(countOf("SELECT COUNT(*) AS c FROM audit_records")).toBe(1);
      expect(NodeFS.existsSync(NodePath.join(qcrLogsDir, "qcr-1.log"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(qcrLogsDir, "qcr-2.log"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(qcrLogsDir, "qcr-3.log"))).toBe(true);
      expect(
        countOf(
          "SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'index' AND name = 'idx_conversations_bot_archive_updated'",
        ),
      ).toBe(0);
    } finally {
      NodeFS.rmSync(qcrLogsDir, { recursive: true, force: true });
    }

    store.close();
  });

  it("persists schedule notifyPolicy, starts silent occurrences quietly, and clears silent on failure", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    const bot = store.saveBot({
      id: "bot-monitor",
      name: "Monitor Bot",
      enabled: true,
      role: "domain",
    });
    const mainConv = store.inbox.createConversation({
      title: "Monitor Bot",
      scope: "bot",
      botId: bot.id,
    });

    const silentSchedule = store.schedules.createSchedule({
      name: "7-server silent check",
      botId: bot.id,
      cron: "5 * * * *",
      promptTemplate: "Check server health silently.",
      reportConversationId: mainConv.id,
      notifyPolicy: "on_report",
    });
    expect(silentSchedule.notifyPolicy).toBe("on_report");
    expect(store.schedules.getSchedule(silentSchedule.id)?.notifyPolicy).toBe("on_report");

    const triggered = store.schedules.triggerSchedule(silentSchedule.id, {
      scheduledAt: "2026-12-17T09:05:00.000Z",
    });
    expect(triggered.occurrence.silent).toBe(true);
    // Upfront trigger card must not be posted to reportConversationId for silent schedules.
    expect(store.inbox.listConversationMessages(mainConv.id)).toHaveLength(0);

    const silentConvIds = store.schedules.listSilentOccurrenceConversationIds();
    expect(silentConvIds.has(`conv_sched_${triggered.rootTask!.id}`)).toBe(true);
    expect(silentConvIds.has(`conv_sched_occ_${triggered.occurrence.id}`)).toBe(true);

    // Explicitly un-silencing removes it from silent conversation IDs.
    const unsilenced = store.schedules.updateOccurrenceSilent(triggered.occurrence.id, false);
    expect(unsilenced.silent).toBe(false);
    expect(
      store.schedules
        .listSilentOccurrenceConversationIds()
        .has(`conv_sched_${triggered.rootTask!.id}`),
    ).toBe(false);

    // Re-silencing and then failing must automatically force silent=false so failures surface.
    store.schedules.updateOccurrenceSilent(triggered.occurrence.id, true);
    const failed = store.schedules.updateOccurrenceStatus(
      triggered.occurrence.id,
      "failed",
      "SSH timeout",
    );
    expect(failed.status).toBe("failed");
    expect(failed.silent).toBe(false);

    // Policy updates persist cleanly.
    const updatedSchedule = store.schedules.updateSchedule(silentSchedule.id, {
      notifyPolicy: "on_failure",
    });
    expect(updatedSchedule.notifyPolicy).toBe("on_failure");
    expect(store.schedules.getSchedule(silentSchedule.id)?.notifyPolicy).toBe("on_failure");

    store.close();
  });
});
