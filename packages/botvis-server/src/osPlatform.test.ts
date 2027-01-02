// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalFetch:off
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { it as effectIt } from "@effect/vitest";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { MessageId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { resolveDynamicStaticUiBundle } from "../../../apps/server/src/uiBundleRegistry.ts";
import {
  buildTapFirstGuidance,
  extractBotFormCard,
  stripIncompleteFormBlock,
  validateBotFormSubmission,
} from "./botFormCard.ts";
import {
  buildProvisionSchemaSql,
  BusinessDatabaseService,
  schemaNameForSlug,
} from "./businessDatabase.ts";
import {
  buildGoldenAppDevGuide,
  buildGoldenStackAndSystemsGuidance,
  evaluateManagedSystemStackPolicy,
  isVagueSystemBuildIntent,
  scaffoldGoldenApp,
  setTreeReadOnly,
} from "./goldenAppScaffold.ts";
import { detectBotDirtySystemsReleaseCard } from "./chatBridge.ts";
import {
  checkManagedSystemCommandGuard,
  checkManagedSystemWriteGuard,
} from "./managedSystemGuard.ts";
import {
  injectScopedProxyRuntimeShim,
  isProcessAlive,
  rewriteScopedLocationHeader,
  rewriteScopedProxyText,
} from "./managedSystems.ts";
import { BotvisControlPlane } from "./runtime.ts";
import { resolveBotvisTurnContext } from "./turnContext.ts";
import { UiBundleManager } from "./uiBundleManager.ts";

const tempDirs: string[] = [];
const activeControlPlanes: BotvisControlPlane[] = [];

function createTempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createTestControlPlane(
  dataDir: string,
  extra: {
    readonly serverPort?: number;
    readonly managedSystemsPortPoolMin?: number;
    readonly managedSystemsPortPoolMax?: number;
  } = {},
): BotvisControlPlane {
  const cp = new BotvisControlPlane({
    dataDir,
    disableAssetHubServer: true,
    managedSystemsPortPoolMin: extra.managedSystemsPortPoolMin ?? 46_000,
    managedSystemsPortPoolMax: extra.managedSystemsPortPoolMax ?? 46_999,
    ...(extra.serverPort !== undefined ? { serverPort: extra.serverPort } : {}),
  });
  activeControlPlanes.push(cp);
  return cp;
}

afterEach(async () => {
  for (const cp of activeControlPlanes.splice(0)) {
    try {
      for (const sys of cp.managedSystems.listSystems()) {
        if (sys.status !== "stopped" || sys.pid) {
          await cp.managedSystems.stopSystem(sys.id);
        }
      }
    } catch {
      // Ignore cleanup errors on already-closed test instances.
    }
    try {
      cp.close();
    } catch {
      // Ignore double-close.
    }
  }
  for (const dir of tempDirs.splice(0)) {
    setTreeReadOnly(dir, false);
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Botvis OS Phase 1 & Phase 2 Platform Suite", () => {
  effectIt.effect(
    "P1-1 & P1-2: extracts/validates BotFormCard and injects toggleable Tap-First guidance into Bot turns",
    () =>
      Effect.gen(function* () {
        const rawAssistantText = [
          "请先确认导入配置：",
          "```botvis-form",
          JSON.stringify({
            id: "form-csv-1",
            title: "客户导入",
            fields: [
              { name: "owner", label: "负责人", type: "text", required: true },
              { name: "budget", label: "预算", type: "number", min: 100 },
              { name: "file", label: "CSV 文件", type: "csv_import" },
            ],
          }),
          "```",
        ].join("\n");

        const extracted = extractBotFormCard(rawAssistantText);
        expect(extracted.text).toBe("请先确认导入配置：");
        expect(extracted.formCard?.id).toBe("form-csv-1");
        expect(extracted.formCard?.fields).toHaveLength(3);

        expect(stripIncompleteFormBlock('思考中...\n```botvis-form\n{"title":"half')).toBe(
          "思考中...",
        );

        const invalid = validateBotFormSubmission(extracted.formCard!, { owner: "", budget: 10 });
        expect(invalid.valid).toBe(false);
        expect(invalid.errors.owner).toBeDefined();
        expect(invalid.errors.budget).toBeDefined();

        const valid = validateBotFormSubmission(extracted.formCard!, {
          owner: "Alice",
          budget: 500,
        });
        expect(valid.valid).toBe(true);

        // P2-6: required data_table must reject normalized empty selection { selectedIds: [] }
        const tableCard = extractBotFormCard(
          [
            "```botvis-form",
            JSON.stringify({
              id: "form-table-req",
              title: "选择行",
              fields: [
                {
                  name: "picks",
                  label: "记录",
                  type: "data_table",
                  required: true,
                  rows: [{ id: "r1", title: "Row 1" }],
                },
              ],
            }),
            "```",
          ].join("\n"),
        ).formCard!;
        expect(validateBotFormSubmission(tableCard, { picks: { selectedIds: [] } }).valid).toBe(
          false,
        );
        expect(validateBotFormSubmission(tableCard, { picks: [] }).valid).toBe(false);
        expect(validateBotFormSubmission(tableCard, { picks: { selectedIds: ["r1"] } }).valid).toBe(
          true,
        );

        // Zero-bloat context assertions (P1-2 + Architecture Discipline #1)
        const dir = createTempDir("botvis-os-p12-");
        const cp = createTestControlPlane(dir);
        const bot = cp.createBot({ name: "Ops Bot", role: "worker" });
        const conv = cp.store.inbox.createConversation({
          botId: bot.id,
          title: "Test Conv",
          scope: "bot",
        });
        const threadId = ThreadId.make(`botvis:conv:${conv.id}`);

        const slimTapFirst = buildTapFirstGuidance(cp.store.getBot(bot.id));
        expect(slimTapFirst).not.toBeNull();
        expect(slimTapFirst!.includes("\n")).toBe(false);
        expect(slimTapFirst!.length).toBeLessThan(160);

        const turnDefault = yield* resolveBotvisTurnContext(cp, {
          threadId,
          projectId: ProjectId.make("botvis-chat-project"),
          messageId: MessageId.make("msg-1"),
          text: "帮我录入客户数据",
          createdBy: "user",
        });
        expect(turnDefault.text).toContain("Tap-First");
        expect(turnDefault.text).toContain("botvis_ask_form");
        // Ordinary Bot with 0 accessible systems gets ZERO golden stack bloat!
        expect(turnDefault.text).not.toContain("botvis-golden-v1");
        expect(turnDefault.text).not.toContain("botvis_app_dev_guide");

        // Vague build intent triggers 2-in-1 onboarding hint dynamically
        expect(isVagueSystemBuildIntent("帮我做一个客户管理系统")).toBe(true);
        expect(isVagueSystemBuildIntent("我选择 Botvis 托管业务系统")).toBe(false);
        const turnVagueBuild = yield* resolveBotvisTurnContext(cp, {
          threadId,
          projectId: ProjectId.make("botvis-chat-project"),
          messageId: MessageId.make("msg-build"),
          text: "帮我做一个客户管理系统",
          createdBy: "user",
        });
        expect(turnVagueBuild.text).toContain("建系统引导");
        expect(turnVagueBuild.text).toContain("botvis_app_create");

        // Once a Bot has an accessible Managed System, it receives a 1-line <80-char routing hint
        expect(
          buildGoldenStackAndSystemsGuidance({ botId: bot.id, accessibleSystems: [] }),
        ).toBeNull();
        const routingHint = buildGoldenStackAndSystemsGuidance({
          botId: bot.id,
          accessibleSystems: [
            {
              slug: "sales-crm",
              name: "Sales CRM",
              status: "running",
              ownerBotId: bot.id,
              toolCount: 4,
            },
          ],
        });
        expect(routingHint).not.toBeNull();
        expect(routingHint!.includes("\n")).toBe(false);
        expect(routingHint!.length).toBeLessThan(80);
        expect(routingHint).toContain("botvis_app_dev_guide");
        expect(routingHint).toContain("botvis_app_list_tools");
        expect(routingHint).toContain("botvis_app_call_tool");

        // Full reference manual is loaded strictly on-demand via buildGoldenAppDevGuide
        const fullGuide = buildGoldenAppDevGuide();
        expect(fullGuide).toContain("botvis-golden-v1");
        expect(fullGuide).toContain("releases/current/");
        expect(fullGuide).toContain("botvis_app_release");

        cp.updateBot(bot.id, { tapFirstInteractive: false });
        expect(buildTapFirstGuidance(cp.store.getBot(bot.id))).toBeNull();
        const turnDisabled = yield* resolveBotvisTurnContext(cp, {
          threadId,
          projectId: ProjectId.make("botvis-chat-project"),
          messageId: MessageId.make("msg-2"),
          text: "帮我录入客户数据",
          createdBy: "user",
        });
        expect(turnDisabled.text).not.toContain("[Tap-First]");
      }),
  );

  it("P1-3: hot-switches Web UI static bundles without server restart and resumes run events by eventSeq", () => {
    const dir = createTempDir("botvis-os-p13-");
    const cp = createTestControlPlane(dir);
    const eventsSeen: string[] = [];
    const manager = new UiBundleManager({
      bundlesDir: NodePath.join(dir, "ui-bundles-test"),
      registerWithCoreHttp: true,
      onChanged: (state) => {
        if (state.activeVersion) eventsSeen.push(state.activeVersion);
      },
    });
    try {
      const stateV1 = manager.installBundle({
        version: "1.0.0",
        activate: true,
        files: {
          "index.html": "<!doctype html><title>v1</title>",
          "assets/app-11111111.js": "console.log('v1');",
        },
      });
      expect(stateV1.activeVersion).toBe("1.0.0");
      const resolved1 = resolveDynamicStaticUiBundle();
      expect(resolved1.version).toBe("1.0.0");
      expect(resolved1.staticDir).toContain("1.0.0");

      const stateV2 = manager.installBundle({
        version: "1.1.0",
        activate: true,
        files: {
          "index.html": "<!doctype html><title>v2</title>",
          "assets/app-22222222.js": "console.log('v2');",
        },
      });
      expect(stateV2.activeVersion).toBe("1.1.0");
      const resolved2 = resolveDynamicStaticUiBundle();
      expect(resolved2.version).toBe("1.1.0");
      expect(resolved2.generation).toBeGreaterThan(resolved1.generation);
      expect(eventsSeen).toEqual(["1.0.0", "1.1.0"]);
    } finally {
      manager.dispose();
    }

    // Resumable run event stream按 runId / eventSeq 断点续传
    cp.publishDomainEvent("run", "run_resume_1", "run.started", {
      runId: "run_resume_1",
      status: "running",
      message: "Step 1 started",
    });
    cp.publishDomainEvent("run", "run_resume_1", "run.progress", {
      runId: "run_resume_1",
      status: "running",
      message: "Step 2 progressing",
    });
    cp.publishDomainEvent("run", "run_resume_1", "run.completed", {
      runId: "run_resume_1",
      status: "completed",
      message: "Done",
    });

    const allEvents = cp.store.osPlatform.listRunStreamEvents("run_resume_1", 0);
    expect(allEvents.map((e) => e.eventSeq)).toEqual([1, 2, 3]);
    const resumed = cp.store.osPlatform.listRunStreamEvents("run_resume_1", 1);
    expect(resumed.map((e) => e.eventSeq)).toEqual([2, 3]);
    expect(resumed[1]?.status).toBe("completed");
  });

  it("P2-1: enforces Multi-Schema DB isolation, Secret Vault injection, backups with retention, and single-schema restore", () => {
    const dir = createTempDir("botvis-os-p21-");
    const cp = createTestControlPlane(dir);
    let backupClockMs = Date.parse("2026-12-23T02:00:00.000Z");
    const dbService = new BusinessDatabaseService({
      store: cp.store,
      vault: cp.vault,
      dataDir: dir,
      backupsDir: NodePath.join(dir, "backups", "business-db"),
      retentionCount: 2,
      autoBackupEnabled: false,
      now: () => {
        backupClockMs += 1_000;
        return new Date(backupClockMs);
      },
    });

    // Verify strict PostgreSQL Multi-Schema DDL contract
    const ddl = buildProvisionSchemaSql({
      schemaName: "app_sales_crm",
      roleName: "role_app_sales_crm",
      password: "secret",
      databaseName: "botvis_business",
    });
    const joined = ddl.join("\n");
    expect(joined).toContain(
      "CREATE SCHEMA IF NOT EXISTS app_sales_crm AUTHORIZATION role_app_sales_crm",
    );
    expect(joined).toContain("REVOKE ALL ON SCHEMA public FROM role_app_sales_crm");
    expect(joined).toContain("ALTER ROLE role_app_sales_crm SET search_path TO app_sales_crm");

    // Provision two isolated schemas
    const crm = dbService.provisionSchema({ slug: "sales-crm", botId: "bot-1" });
    const erp = dbService.provisionSchema({ slug: "mini-erp", botId: "bot-2" });
    expect(crm.record.schemaName).toBe(schemaNameForSlug("sales-crm"));
    expect(erp.record.schemaName).toBe("app_mini_erp");
    expect(cp.vault.getSecretMetadata(crm.secretKey)).not.toBeNull();
    expect(dbService.resolveSchemaDatabaseUrl("sales-crm", "bot-1")).toContain(
      "search_path=app_sales_crm",
    );

    // Write isolated records into CRM and ERP
    const crmDb = new NodeSqlite.DatabaseSync(crm.localSchemaDbPath!);
    const erpDb = new NodeSqlite.DatabaseSync(erp.localSchemaDbPath!);
    try {
      const now = "2026-12-23T02:00:00.000Z";
      crmDb
        .prepare(
          "INSERT INTO records (id, collection, title, status, amount, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run("c1", "leads", "Acme Lead", "active", 1200, "{}", now, now);
      erpDb
        .prepare(
          "INSERT INTO records (id, collection, title, status, amount, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run("e1", "orders", "Order #1", "done", 800, "{}", now, now);
    } finally {
      crmDb.close();
      erpDb.close();
    }

    // Create 3 schema backups -> retentionCount=2 should prune the oldest automatically!
    const b1 = dbService.backupSchema("sales-crm");
    const b2 = dbService.backupSchema("sales-crm");
    const b3 = dbService.backupSchema("sales-crm");
    expect(NodeFS.existsSync(b3.filePath)).toBe(true);
    const remainingCrmBackups = cp.store.osPlatform.listBusinessDbBackups({
      slug: "sales-crm",
      scope: "schema",
    });
    expect(remainingCrmBackups).toHaveLength(2);
    expect(remainingCrmBackups.map((b) => b.id)).not.toContain(b1.id);
    expect(remainingCrmBackups.map((b) => b.id)).toContain(b2.id);

    // Corrupt/delete CRM records, then restore single schema from b3 without touching ERP!
    const crmMutate = new NodeSqlite.DatabaseSync(crm.localSchemaDbPath!);
    crmMutate.exec("DELETE FROM records");
    crmMutate.close();

    const restored = dbService.restoreBackup(b3.id);
    expect(restored.restoredSchema).toBe("app_sales_crm");
    expect(restored.restoredRows).toBe(1);

    const verifyCrm = new NodeSqlite.DatabaseSync(crm.localSchemaDbPath!, { readOnly: true });
    const verifyErp = new NodeSqlite.DatabaseSync(erp.localSchemaDbPath!, { readOnly: true });
    try {
      const crmRows = verifyCrm.prepare("SELECT * FROM records").all() as Array<{ title: string }>;
      const erpRows = verifyErp.prepare("SELECT * FROM records").all() as Array<{ title: string }>;
      expect(crmRows).toHaveLength(1);
      expect(crmRows[0]?.title).toBe("Acme Lead");
      expect(erpRows).toHaveLength(1);
      expect(erpRows[0]?.title).toBe("Order #1");
    } finally {
      verifyCrm.close();
      verifyErp.close();
    }

    const fullBackup = dbService.backupFull();
    expect(fullBackup.scope).toBe("full");
    expect(NodeFS.existsSync(fullBackup.filePath)).toBe(true);
  });

  it("P2-2: scaffolds dual-form Golden App Stack (repo/ git + read-only releases/current/) and enforces bounded scope + anti-bypass guardrails", () => {
    const dir = createTempDir("botvis-os-p22-");
    const targetDir = NodePath.join(dir, "inventory-app");
    const result = scaffoldGoldenApp({
      slug: "inventory-app",
      name: "Inventory Hub",
      targetDir,
    });
    expect(result.manifest.stack).toBe("botvis-golden-v1");
    expect(result.manifest.mcpPath).toBe("/mcp");
    expect(result.manifest.healthPath).toBe("/health");
    expect(result.manifest.schema).toBe("app_inventory_app");
    expect(result.initialCommitSha.length).toBeGreaterThanOrEqual(7);
    expect(result.initialReleaseId.startsWith("rel_")).toBe(true);

    // Dual-form physical isolation: repo/ (git initialized) + releases/current/ (read-only snapshot)
    expect(NodeFS.existsSync(NodePath.join(targetDir, "repo", ".git"))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(targetDir, "repo", "botvis-app.json"))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(targetDir, "repo", "src", "server.ts"))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(targetDir, "repo", "web", "vite.config.ts"))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(targetDir, "repo", "runtime", "boot.mjs"))).toBe(true);
    expect(
      NodeFS.existsSync(NodePath.join(targetDir, "releases", "current", ".botvis-release.json")),
    ).toBe(true);
    expect(
      NodeFS.existsSync(NodePath.join(targetDir, "releases", "current", "runtime", "boot.mjs")),
    ).toBe(true);

    // Verify src/server.ts implements /mcp tools/call end-to-end
    const serverTs = NodeFS.readFileSync(
      NodePath.join(targetDir, "repo", "src", "server.ts"),
      "utf8",
    );
    expect(serverTs).toContain('req.method === "tools/call"');
    expect(serverTs).toContain("records_upsert");
    expect(serverTs).toContain("records_stats");
    expect(serverTs).toContain("records_delete");

    // Bounded scope guard
    const goldenDecision = evaluateManagedSystemStackPolicy({});
    expect(goldenDecision.allowed).toBe(true);
    expect(goldenDecision.stack).toBe("botvis-golden-v1");

    const customBlocked = evaluateManagedSystemStackPolicy({ stack: "custom" });
    expect(customBlocked.allowed).toBe(false);
    expect(customBlocked.requiresConfirmation).toBe(true);
    expect(customBlocked.warning).toContain("自定义技术栈");

    const customConfirmed = evaluateManagedSystemStackPolicy({
      stack: "custom",
      confirmCustomStack: true,
    });
    expect(customConfirmed.allowed).toBe(true);
    expect(customConfirmed.requiresConfirmation).toBe(false);

    // Anti-bypass guardrails
    const appsBase = NodePath.join(dir, "managed-apps");
    const writeBlocked = checkManagedSystemWriteGuard({
      targetPath: NodePath.join(appsBase, "crm", "releases", "current", "runtime", "boot.mjs"),
      appsBaseDir: appsBase,
    });
    expect(writeBlocked.allowed).toBe(false);
    expect(writeBlocked.code).toBe("managed_system_releases_readonly");
    expect(writeBlocked.message).toContain("botvis_app_release");

    const writeRepoAllowed = checkManagedSystemWriteGuard({
      targetPath: NodePath.join(appsBase, "crm", "repo", "runtime", "boot.mjs"),
      appsBaseDir: appsBase,
    });
    expect(writeRepoAllowed.allowed).toBe(true);

    const bypassBareNode = checkManagedSystemCommandGuard({
      command: "node runtime/boot.mjs",
      cwd: NodePath.join(appsBase, "crm", "repo"),
      appsBaseDir: appsBase,
    });
    expect(bypassBareNode.allowed).toBe(false);
    expect(bypassBareNode.code).toBe("managed_system_supervisor_bypass");

    const bypassNohup = checkManagedSystemCommandGuard({
      command: "nohup npm start &",
      cwd: NodePath.join(appsBase, "crm", "repo"),
      appsBaseDir: appsBase,
    });
    expect(bypassNohup.allowed).toBe(false);
    expect(bypassNohup.code).toBe("managed_system_supervisor_bypass");

    const mutateReleasesCmd = checkManagedSystemCommandGuard({
      command: "rm -rf ../releases/current",
      cwd: NodePath.join(appsBase, "crm", "repo"),
      appsBaseDir: appsBase,
    });
    expect(mutateReleasesCmd.allowed).toBe(false);
    expect(mutateReleasesCmd.code).toBe("managed_system_releases_readonly");

    const safeSyntaxCheck = checkManagedSystemCommandGuard({
      command: "node --check runtime/boot.mjs",
      cwd: NodePath.join(appsBase, "crm", "repo"),
      appsBaseDir: appsBase,
    });
    expect(safeSyntaxCheck.allowed).toBe(true);
  });

  it("P2-2 dual-form release pipeline: isolates broken repo/ edits, passes blue-green health probe, switches releases/current, rolls back, reverts, and triggers turn-end dirty release card", async () => {
    const dir = createTempDir("botvis-os-release-");
    const cp = createTestControlPlane(dir);
    const bot = cp.createBot({ name: "Builder Bot", role: "worker" });

    const created = await cp.managedSystems.createSystem({
      botId: bot.id,
      slug: "orders-app",
      name: "Orders App",
      autoStartNow: true,
    });
    const sys = created.system;
    expect(sys.status).toBe("running");
    expect(sys.activeReleaseId).toBeTruthy();
    expect(sys.hasUnreleasedChanges).toBe(false);

    // Clean repo -> no turn-end release card
    expect(detectBotDirtySystemsReleaseCard(cp, bot.id)).toBeNull();

    // Anti-bypass guardrail wired into runtime startBackgroundRun
    expect(() =>
      cp.startBackgroundRun({
        scope: "bot",
        botId: bot.id,
        command: "node runtime/boot.mjs",
        cwd: NodePath.join(sys.rootDir, "repo"),
      }),
    ).toThrow(/botvis_app_release/i);

    const bootPath = NodePath.join(sys.rootDir, "repo", "runtime", "boot.mjs");
    const originalBoot = NodeFS.readFileSync(bootPath, "utf8");

    // 1. Break repo/ syntax -> running releases/current MUST stay completely healthy!
    NodeFS.writeFileSync(bootPath, `${originalBoot}\nconst broken = (((\n`, "utf8");
    const dirtyBroken = cp.managedSystems.getRepoDirtyStatus(sys.id);
    expect(dirtyBroken.dirty).toBe(true);
    expect(dirtyBroken.changedFiles).toContain("runtime/boot.mjs");

    // Turn-end automatic Git dirty check emits deterministic release card
    const releaseCard = detectBotDirtySystemsReleaseCard(cp, bot.id);
    expect(releaseCard).not.toBeNull();
    expect(releaseCard?.systems).toHaveLength(1);
    expect(releaseCard?.systems[0]?.slug).toBe("orders-app");

    // Release must fail syntax gate without killing running service
    await expect(cp.managedSystems.releaseSystem(sys.id)).rejects.toThrow(/Syntax check failed/i);
    const healthWhileBroken = await fetch(`http://127.0.0.1:${sys.port}/health`, {
      headers: { connection: "close" },
    });
    expect(healthWhileBroken.ok).toBe(true);
    await healthWhileBroken.text();

    // 2. Write valid v2 change in repo/ -> getRepoDiff -> releaseSystem (blue-green probe + atomic cutover)
    const v2Boot = originalBoot.replace(
      "pid: process.pid, port: PORT",
      'pid: process.pid, port: PORT, versionTag: "v2-released"',
    );
    NodeFS.writeFileSync(bootPath, v2Boot, "utf8");
    const diff = cp.managedSystems.getRepoDiff(sys.id);
    expect(diff.dirty).toBe(true);
    expect(diff.diffText).toContain("v2-released");

    const released = await cp.managedSystems.releaseSystem(sys.id, {
      commitMessage: "feat: add v2 versionTag to health",
    });
    expect(released.verifiedHealth).toBe(true);
    expect(released.previousReleaseId).toBe(sys.activeReleaseId);
    expect(released.release.releaseId).not.toBe(sys.activeReleaseId);
    expect(cp.managedSystems.getRepoDirtyStatus(sys.id).dirty).toBe(false);
    expect(detectBotDirtySystemsReleaseCard(cp, bot.id)).toBeNull();

    const healthV2 = (await (
      await fetch(`http://127.0.0.1:${released.system.port}/health`, {
        headers: { connection: "close" },
      })
    ).json()) as { versionTag?: string };
    expect(healthV2.versionTag).toBe("v2-released");

    // 3. Rollback to previous release slot -> health reverts cleanly
    const rolledBack = await cp.managedSystems.rollbackRelease(sys.id);
    expect(rolledBack.release.releaseId).toBe(sys.activeReleaseId);
    const healthV1 = (await (
      await fetch(`http://127.0.0.1:${rolledBack.system.port}/health`, {
        headers: { connection: "close" },
      })
    ).json()) as { versionTag?: string };
    expect(healthV1.versionTag).toBeUndefined();

    // 4. Revert unreleased edits in repo/
    NodeFS.writeFileSync(bootPath, `${originalBoot}\n// temp edit\n`, "utf8");
    expect(cp.managedSystems.getRepoDirtyStatus(sys.id).dirty).toBe(true);
    const reverted = cp.managedSystems.revertRepoChanges(sys.id);
    expect(reverted.dirty).toBe(false);
  });

  it("P1-3 + P2-3 + P2-4: boots real Golden App on auto port pool, proxies with LAN passcode, runs cross-Bot MCP calls, and reattaches detached process across Core Server restart", async () => {
    const dir = createTempDir("botvis-os-e2e-");

    // Occupy the pool's first port to verify port pool skips busy ports automatically
    const blocker = NodeNet.createServer();
    await new Promise<void>((resolve, reject) => {
      blocker.once("error", reject);
      blocker.listen(0, "127.0.0.1", () => resolve());
    });
    const blockedPort = (blocker.address() as NodeNet.AddressInfo).port;
    const poolBounds = {
      managedSystemsPortPoolMin: blockedPort,
      managedSystemsPortPoolMax: Math.min(65_535, blockedPort + 50),
    };
    const cp1 = createTestControlPlane(dir, poolBounds);
    const botAlpha = cp1.createBot({ name: "Bot Alpha", role: "worker" });
    const botBeta = cp1.createBot({ name: "Bot Beta", role: "worker" });

    try {
      const created = await cp1.managedSystems.createSystem({
        botId: botAlpha.id,
        slug: "crm-live",
        name: "CRM Live",
        lanExposed: true,
        lanPasscode: "secret-lan-99",
        mcpAccessPolicy: "workspace",
        autoStartNow: true,
      });

      const sys = created.system;
      expect(sys.status).toBe("running");
      expect(sys.pid).toBeGreaterThan(0);
      expect(sys.port).toBeGreaterThanOrEqual(blockedPort + 1);
      expect(sys.port).toBeLessThanOrEqual(poolBounds.managedSystemsPortPoolMax);
      expect(sys.discoveredTools.map((t) => t.qualifiedName)).toContain(
        "app_crm_live__records_upsert",
      );

      // Track data_changed events emitted when MCP mutations run (P2-5 refresh bridge)
      const dataChangedEvents: Array<Record<string, unknown>> = [];
      cp1.subscribe((ev) => {
        if (ev.type === "managed_system.data_changed") {
          dataChangedEvents.push(ev.payload);
        }
      });

      // P2-4: Bot Beta (NOT the owner!) discovers & calls Bot Alpha's Managed System via global MCP bus!
      const betaTools = cp1.managedSystems.listAccessibleMcpTools(botBeta.id);
      expect(betaTools.some((t) => t.qualifiedName === "app_crm_live__records_upsert")).toBe(true);

      const upsertRes = await cp1.managedSystems.invokeMcpTool({
        toolName: "app_crm_live__records_upsert",
        arguments: { title: "Cross-Bot Deal", status: "active", amount: 4500 },
        callerBotId: botBeta.id,
      });
      expect(upsertRes.isError).toBe(false);
      expect(upsertRes.mutatesData).toBe(true);
      expect(dataChangedEvents).toHaveLength(1);
      expect(dataChangedEvents[0]?.appSlug).toBe("crm-live");

      const statsRes = await cp1.managedSystems.invokeMcpTool({
        appSlug: "crm-live",
        toolName: "records_stats",
        arguments: {},
        callerBotId: botBeta.id,
      });
      expect(statsRes.isError).toBe(false);
      expect(
        (statsRes.structuredContent as { totalCount: number; totalAmount: number }).totalCount,
      ).toBe(1);
      expect(
        (statsRes.structuredContent as { totalCount: number; totalAmount: number }).totalAmount,
      ).toBe(4500);

      // Enforce owner_only access policy blocks Bot Beta
      cp1.managedSystems.updateSystem(sys.id, { mcpAccessPolicy: "owner_only" });
      await expect(
        cp1.managedSystems.invokeMcpTool({
          appSlug: "crm-live",
          toolName: "records_list",
          callerBotId: botBeta.id,
        }),
      ).rejects.toThrow(/not authorized/i);
      cp1.managedSystems.updateSystem(sys.id, { mcpAccessPolicy: "workspace" });

      // P2-3: Unified Reverse Proxy (same-origin iframe headers + LAN passcode guard)
      const localUiRes = await cp1.managedSystems.proxyRequest({
        appSlug: "crm-live",
        method: "GET",
        subpath: "/",
        search: "",
        headers: {},
        remoteAddress: "127.0.0.1",
      });
      expect(localUiRes.status).toBe(200);
      expect(localUiRes.headers["content-security-policy"]).toBe(
        "frame-ancestors 'self' wails: http://wails.localhost http://wails.localhost:* http://127.0.0.1:* http://localhost:*",
      );
      expect(Buffer.from(localUiRes.body).toString("utf8")).toContain("CRM Live");

      const mount = "/_botvis_app/" + "a".repeat(48);
      const scopedUi = await cp1.managedSystems.proxyRequest({
        appSlug: "crm-live",
        method: "GET",
        subpath: "/",
        search: "",
        headers: { "x-botvis-app-mount": mount },
        remoteAddress: "127.0.0.1",
      });
      expect(scopedUi.status).toBe(200);
      expect(scopedUi.headers["referrer-policy"]).toBe("no-referrer");
      expect(scopedUi.headers["content-length"]).toBeUndefined();
      const scopedHtml = Buffer.from(scopedUi.body).toString("utf8");
      expect(scopedHtml).toContain(mount + sys.proxyBasePath);
      expect(scopedHtml).toContain("data-botvis-app-mount-shim");

      const lanNoPass = await cp1.managedSystems.proxyRequest({
        appSlug: "crm-live",
        method: "GET",
        subpath: "/api/records",
        search: "",
        headers: {},
        remoteAddress: "192.168.1.50",
      });
      expect(lanNoPass.status).toBe(401);

      const lanWithPass = await cp1.managedSystems.proxyRequest({
        appSlug: "crm-live",
        method: "GET",
        subpath: "/api/records",
        search: "",
        headers: { "x-botvis-app-passcode": "secret-lan-99" },
        remoteAddress: "192.168.1.50",
      });
      expect(lanWithPass.status).toBe(200);
      expect(Buffer.from(lanWithPass.body).toString("utf8")).toContain("Cross-Bot Deal");

      // P1-3: Simulate Core Server restart -> cp1.close() must NOT kill the detached child!
      const originalPid = sys.pid!;
      const originalPort = sys.port!;
      cp1.close();
      expect(isProcessAlive(originalPid)).toBe(true);

      // Start fresh Core Server instance against same dataDir and Reattach!
      const cp2 = createTestControlPlane(dir, poolBounds);
      const reattachResult = await cp2.managedSystems.reattachSurvivingProcesses();
      expect(reattachResult.reattachedIds).toContain(sys.id);

      const reattached = cp2.managedSystems.getSystem(sys.id)!;
      expect(reattached.status).toBe("running");
      expect(reattached.reattached).toBe(true);
      expect(reattached.pid).toBe(originalPid);
      expect(reattached.port).toBe(originalPort);
      expect(reattached.discoveredTools.length).toBeGreaterThanOrEqual(4);

      // Stop cleanly at end
      const stopped = await cp2.managedSystems.stopSystem(sys.id);
      expect(stopped.status).toBe("stopped");
      expect(isProcessAlive(originalPid)).toBe(false);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it("restarts surviving managed apps on reattach when Core Server rotates to a new port or pid state lacks gatewayProxyUrl", async () => {
    const dir = createTempDir("botvis-os-gateway-port-");
    const cp1 = createTestControlPlane(dir, { serverPort: 59083 });
    const bot = cp1.createBot({ name: "Gateway Bot" });

    const created = await cp1.managedSystems.createSystem({
      botId: bot.id,
      slug: "gateway-rotate",
      name: "Gateway Rotate",
      stack: "botvis-golden-v1",
      autoStart: true,
      autoStartNow: true,
    });
    const sys = created.system;
    const pid1 = sys.pid!;
    const appPort = sys.port!;
    const pidFile = NodePath.join(dir, "state", "managed-systems", "gateway-rotate.pid.json");

    const state1 = JSON.parse(NodeFS.readFileSync(pidFile, "utf8")) as {
      pid: number;
      gatewayProxyUrl?: string;
    };
    expect(state1.pid).toBe(pid1);
    expect(state1.gatewayProxyUrl).toBe(
      "http://127.0.0.1:59083/api/extensions/botvis.core/apps-gateway",
    );

    // Simulate Core Server restart on a NEW ephemeral port (59083 -> 53025)
    cp1.close();
    expect(isProcessAlive(pid1)).toBe(true);

    const cp2 = createTestControlPlane(dir, { serverPort: 53025 });
    const res2 = await cp2.managedSystems.reattachSurvivingProcesses();
    expect(res2.restartedIds).toContain(sys.id);
    expect(res2.reattachedIds).not.toContain(sys.id);

    const afterRotate = cp2.managedSystems.getSystem(sys.id)!;
    expect(afterRotate.status).toBe("running");
    expect(afterRotate.pid).toBeTruthy();
    expect(afterRotate.pid).not.toBe(pid1);
    expect(afterRotate.port).toBe(appPort);
    expect(isProcessAlive(pid1)).toBe(false);

    const state2 = JSON.parse(NodeFS.readFileSync(pidFile, "utf8")) as {
      pid: number;
      gatewayProxyUrl?: string;
    };
    expect(state2.pid).toBe(afterRotate.pid);
    expect(state2.gatewayProxyUrl).toBe(
      "http://127.0.0.1:53025/api/extensions/botvis.core/apps-gateway",
    );

    // Simulate legacy pid file without gatewayProxyUrl (e.g. upgrading from 27.102.1)
    const pid2 = afterRotate.pid!;
    const legacyState = { ...state2 };
    delete legacyState.gatewayProxyUrl;
    NodeFS.writeFileSync(pidFile, `${JSON.stringify(legacyState, null, 2)}\n`, "utf8");
    cp2.close();

    const cp3 = createTestControlPlane(dir, { serverPort: 53025 });
    const res3 = await cp3.managedSystems.reattachSurvivingProcesses();
    expect(res3.restartedIds).toContain(sys.id);
    const afterLegacy = cp3.managedSystems.getSystem(sys.id)!;
    expect(afterLegacy.status).toBe("running");
    expect(afterLegacy.pid).not.toBe(pid2);
    expect(isProcessAlive(pid2)).toBe(false);

    const state3 = JSON.parse(NodeFS.readFileSync(pidFile, "utf8")) as {
      gatewayProxyUrl?: string;
    };
    expect(state3.gatewayProxyUrl).toBe(
      "http://127.0.0.1:53025/api/extensions/botvis.core/apps-gateway",
    );

    await cp3.managedSystems.stopSystem(sys.id);
  });

  it("rewrites scoped proxy assets, redirects, and runtime shim without double-prefixing or clobbering sibling slugs", () => {
    const mount = "/_botvis_app/" + "c".repeat(48);
    const base = "/api/extensions/botvis.core/apps/orders";

    const js = `const api="${base}/api/items";const already="${mount}${base}/api/ok";const other="${base}-v2/api";`;
    const rewrittenJs = rewriteScopedProxyText(js, base, mount);
    expect(rewrittenJs).toContain(`const api="${mount}${base}/api/items"`);
    expect(rewrittenJs).toContain(`const already="${mount}${base}/api/ok"`);
    expect(rewrittenJs).toContain(`const other="${base}-v2/api"`);

    expect(rewriteScopedLocationHeader(`${base}/login?next=1`, base, mount)).toBe(
      `${mount}${base}/login?next=1`,
    );
    expect(rewriteScopedLocationHeader(`${mount}${base}/login`, base, mount)).toBe(
      `${mount}${base}/login`,
    );
    expect(rewriteScopedLocationHeader("https://example.com/auth", base, mount)).toBe(
      "https://example.com/auth",
    );

    const html = "<!doctype html><html><head><title>Orders</title></head><body></body></html>";
    const shimmed = injectScopedProxyRuntimeShim(html, base, mount);
    expect(shimmed).toContain('<head><script data-botvis-app-mount-shim="">');
    expect(shimmed).toContain(JSON.stringify(mount));
    expect(shimmed).toContain(JSON.stringify(base));
  });
});
