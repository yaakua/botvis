// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  BotvisProjectionsStore,
  computeNextCronRun,
  evaluateApprovalPolicy,
  exportBackup,
  InvalidRiskActionError,
  PlaintextSecretError,
  restoreBackup,
  type RiskAction,
} from "./index.ts";

const FIXED_NOW = new Date("2026-05-01T10:00:00.000Z");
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

describe("@botvis/execution: Projections, Schedules, Governance, Backup/Restore", () => {
  it("sorts Inbox across all 9 priority tiers, filters unread, keeps ReadReceipt independent, and guards batch ops", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    const statuses = [
      "cancelled",
      "done",
      "queued",
      "to_verify",
      "in_progress",
      "failed",
      "blocked",
      "approval",
      "needs_user",
    ] as const;

    const byStatus = new Map<string, string>();
    for (const status of statuses) {
      const task = store.inbox.createTask({ title: `Task ${status}`, status });
      byStatus.set(status, task.id);
    }

    const ordered = store.inbox.listInbox({ filter: "all" });
    expect(ordered.map((t) => t.status)).toEqual([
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

    // Independent ReadReceipt must NOT alter task status or needsAction
    const approvalId = byStatus.get("approval")!;
    const blockedId = byStatus.get("blocked")!;
    const receipts = store.inbox.markRead([approvalId, blockedId], "user-1");
    expect(receipts).toHaveLength(2);
    expect(store.inbox.getTask(approvalId)?.status).toBe("approval");
    expect(store.inbox.getTask(approvalId)?.needsAction).toBe(true);
    expect(store.inbox.getTask(blockedId)?.status).toBe("blocked");

    const unread = store.inbox.listInbox({ filter: "unread", userId: "user-1" });
    expect(unread.some((t) => t.id === approvalId)).toBe(false);
    expect(unread.some((t) => t.id === blockedId)).toBe(false);
    expect(unread).toHaveLength(7);

    // Guarded idempotent batch actions
    const failedId = byStatus.get("failed")!;
    const doneId = byStatus.get("done")!;
    const batchArchive = store.inbox.batchTaskAction({
      action: "archive",
      taskIds: [approvalId, blockedId, doneId, "missing_id"],
      idempotencyKey: "batch_archive_1",
    });
    expect(batchArchive.succeeded).toBe(1);
    expect(batchArchive.failed).toBe(3);
    expect(batchArchive.items.find((i) => i.taskId === approvalId)?.status).toBe("invalid_state");
    expect(batchArchive.items.find((i) => i.taskId === blockedId)?.status).toBe("invalid_state");
    expect(batchArchive.items.find((i) => i.taskId === "missing_id")?.status).toBe("not_found");

    const batchReplay = store.inbox.batchTaskAction({
      action: "archive",
      taskIds: [approvalId, blockedId, doneId, "missing_id"],
      idempotencyKey: "batch_archive_1",
    });
    expect(batchReplay).toEqual(batchArchive);

    const batchRetry = store.inbox.batchTaskAction({
      action: "retry",
      taskIds: [failedId, approvalId],
    });
    expect(batchRetry.succeeded).toBe(1);
    expect(store.inbox.getTask(failedId)?.status).toBe("queued");
    expect(batchRetry.items.find((i) => i.taskId === approvalId)?.status).toBe("invalid_state");

    const batchCancel = store.inbox.batchTaskAction({
      action: "cancel",
      taskIds: [blockedId, byStatus.get("queued")!],
    });
    expect(batchCancel.items.find((i) => i.taskId === blockedId)?.status).toBe("invalid_state");
    expect(batchCancel.items.find((i) => i.taskId === byStatus.get("queued"))?.status).toBe(
      "succeeded",
    );
    store.close();
  });

  it("enforces schedule dedupe, concurrencyPolicy, misfirePolicy, and parent+child task links", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    expect(computeNextCronRun("*/15 * * * *", FIXED_NOW, "UTC")).toBe("2026-05-01T10:15:00.000Z");

    const sched = store.schedules.createSchedule({
      name: "Nightly Audit",
      promptTemplate: "Check repos",
      cron: "0 * * * *",
      botId: "bot_audit",
      targetScope: "portfolio",
      targetProjectIds: ["proj_a", "proj_b"],
      concurrencyPolicy: "skip",
      misfirePolicy: "run_once",
      maxActiveOccurrences: 1,
    });

    const first = store.schedules.triggerSchedule(sched.id, {
      scheduledAt: "2026-05-01T11:00:00.000Z",
      now: FIXED_NOW,
    });
    expect(first.deduplicated).toBe(false);
    expect(first.skipped).toBe(false);
    expect(first.rootTask).not.toBeNull();
    expect(first.childTasks).toHaveLength(2);
    expect(store.inbox.listTaskProjectLinks(first.rootTask!.id).map((l) => l.projectId)).toEqual([
      "proj_a",
      "proj_b",
    ]);

    // Dedupe same minute bucket
    const dup = store.schedules.triggerSchedule(sched.id, {
      scheduledAt: "2026-05-01T11:00:42.000Z",
      now: FIXED_NOW,
    });
    expect(dup.deduplicated).toBe(true);
    expect(dup.occurrence.id).toBe(first.occurrence.id);

    // Concurrency skip when active >= maxActiveOccurrences
    const skipped = store.schedules.triggerSchedule(sched.id, {
      scheduledAt: "2026-05-01T12:00:00.000Z",
      now: FIXED_NOW,
    });
    expect(skipped.skipped).toBe(true);
    expect(skipped.occurrence.status).toBe("skipped");

    // Complete first occurrence, then evaluate 3 missed hourly runs under run_once
    store.schedules.updateOccurrenceStatus(first.occurrence.id, "completed");
    store.schedules.updateSchedule(sched.id, {
      lastRunAt: "2026-05-01T12:00:00.000Z",
      nextRunAt: "2026-05-01T13:00:00.000Z",
    });
    const due = store.schedules.evaluateDueSchedules(new Date("2026-05-01T15:05:00.000Z"));
    expect(due).toHaveLength(1);
    expect(due[0]!.triggeredOccurrences).toHaveLength(1);
    expect(due[0]!.skippedMisfires).toBe(2);
    store.close();
  });

  it("validates RiskAction strictly, blocks untrusted escalation, audits approvals, and rejects secret memories", async () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });

    expect(() => evaluateApprovalPolicy({ action: "drop_production_db" as RiskAction })).toThrow(
      InvalidRiskActionError,
    );

    const untrustedPolicy = evaluateApprovalPolicy({
      action: "policy_change",
      untrustedInput: true,
    });
    expect(untrustedPolicy.decision).toBe("deny");
    expect(untrustedPolicy.untrustedInputBlocked).toBe(true);

    const untrustedWrite = evaluateApprovalPolicy({ action: "modify_code", untrustedInput: true });
    expect(untrustedWrite.decision).toBe("require_approval");
    expect(untrustedWrite.untrustedInputBlocked).toBe(true);

    const task = store.inbox.createTask({ title: "Deploy service", status: "queued" });
    expect(() =>
      store.governance.createApprovalRequest({
        taskId: task.id,
        actor: "webhook",
        action: "policy_change",
        summary: "Malicious policy change",
        untrustedSource: true,
      }),
    ).toThrow(/denied by approval policy/i);
    expect(
      store.governance.listAuditRecords({ taskId: task.id }).some((a) => a.result === "denied"),
    ).toBe(true);

    const approval = store.governance.createApprovalRequest({
      taskId: task.id,
      actor: "bot_1",
      action: "deploy",
      summary: "Deploy v1.2",
    });
    expect(store.inbox.getTask(task.id)?.status).toBe("approval");

    const decided = store.governance.decideApproval(approval.id, "approved", {
      decidedBy: "owner",
      note: "LGTM",
    });
    expect(decided.approval.status).toBe("approved");
    expect(decided.task?.status).toBe("queued");
    expect(
      store.governance.listAuditRecords({ taskId: task.id }).some((a) => a.approvedBy === "owner"),
    ).toBe(true);

    // Scoped BotMemory + plaintext secret rejection + userLocked guard
    expect(() =>
      store.governance.saveBotMemory({
        botId: "bot_1",
        scope: "project",
        projectId: "proj_1",
        sourceRef: "chat:1",
        contentRef: "mem:1",
        content: "Use key sk-ant-secretmemory1234567890",
      }),
    ).toThrow(PlaintextSecretError);

    const mem = store.governance.saveBotMemory({
      botId: "bot_1",
      scope: "project",
      projectId: "proj_1",
      sourceRef: "chat:1",
      contentRef: "mem:1",
      content: "Prefer pnpm test",
      userLocked: true,
    });
    expect(
      store.governance.listBotMemories({ botId: "bot_1", scope: "project", projectId: "proj_2" }),
    ).toHaveLength(0);
    expect(
      store.governance.listBotMemories({ botId: "bot_1", scope: "project", projectId: "proj_1" }),
    ).toHaveLength(1);
    expect(() => store.governance.deleteBotMemory(mem.id)).toThrow(/userLocked/);

    // IdempotencyStore + rebuildProjections
    let calls = 0;
    const firstCall = await store.idempotency.withIdempotency("idem_op_1", "test_op", async () => {
      calls += 1;
      return { response: { ok: true, count: calls }, statusCode: 201 };
    });
    const secondCall = await store.idempotency.withIdempotency("idem_op_1", "test_op", async () => {
      calls += 1;
      return { response: { ok: true, count: calls }, statusCode: 201 };
    });
    expect(firstCall.replayed).toBe(false);
    expect(secondCall.replayed).toBe(true);
    expect(calls).toBe(1);

    const rebuilt = store.rebuildProjections();
    expect(rebuilt.replayedEvents).toBeGreaterThan(0);
    expect(rebuilt.tasks).toBe(1);
    expect(rebuilt.approvals).toBe(1);
    expect(store.inbox.getTask(task.id)?.status).toBe("queued");
    store.close();
  });

  it("exports SQLite + secret-free JSON backup and restores with missing projects & suspended runs", async () => {
    const tmpDir = makeTempDir("botvis-backup-");
    const validProjDir = NodePath.join(tmpDir, "valid-repo");
    const missingProjDir = NodePath.join(tmpDir, "deleted-repo");
    NodeFS.mkdirSync(validProjDir, { recursive: true });

    const sourceDbPath = NodePath.join(tmpDir, "source.sqlite");
    const source = new BotvisProjectionsStore({ dbPath: sourceDbPath, now: () => FIXED_NOW });
    expect(source.database.getJournalMode()).toBe("wal");

    source.saveProject({
      id: "proj_valid",
      rootGroupId: "rg_1",
      hostId: "local",
      name: "Valid",
      realPath: validProjDir,
      workspaceRoot: validProjDir,
      gitCommonDir: null,
      remoteUrl: null,
      defaultBranch: "main",
      scanFingerprint: "fp1",
      kind: "backend",
      derivedTags: ["ts"],
      userTags: [],
      aliases: [],
      logoRef: null,
      userLogoRef: null,
      status: "active",
      lastSeenAt: FIXED_NOW.toISOString(),
    });
    source.saveProject({
      id: "proj_missing",
      rootGroupId: "rg_1",
      hostId: "local",
      name: "Missing",
      realPath: missingProjDir,
      workspaceRoot: missingProjDir,
      gitCommonDir: null,
      remoteUrl: null,
      defaultBranch: "main",
      scanFingerprint: "fp2",
      kind: "web",
      derivedTags: [],
      userTags: [],
      aliases: [],
      logoRef: null,
      userLogoRef: null,
      status: "active",
      lastSeenAt: FIXED_NOW.toISOString(),
    });
    source.saveAccount({
      id: "acct_1",
      provider: "claude",
      displayName: "Claude Main",
      credentialRef: "keychain://botvis/claude-main",
      hostId: "local",
      enabled: true,
      health: "healthy",
      maxConcurrentRuns: 2,
    });
    const activeTask = source.inbox.createTask({
      title: "In-flight deploy",
      status: "in_progress",
      primaryProjectId: "proj_valid",
    });
    source.saveRun({
      id: "run_active",
      taskId: activeTask.id,
      conversationId: null,
      provider: "claude",
      accountId: "acct_1",
      model: "claude-sonnet-4-6",
      nativeSessionId: "s1",
      worktreeId: "wt1",
      status: "running",
      continuesRunId: null,
      startedAt: FIXED_NOW.toISOString(),
      completedAt: null,
    });

    source.governance.saveBotMemory({
      id: "mem_global_backup",
      scope: "global",
      sourceBotId: "bot_1",
      sourceRef: "manual",
      contentRef: "inline:global",
      content: "Always run typecheck before merging",
      category: "constraint",
      userLocked: true,
      createdBy: "user",
    });

    const sqliteCopyPath = NodePath.join(tmpDir, "backup.sqlite");
    const bundlePath = NodePath.join(tmpDir, "backup.json");
    const bundle = await exportBackup(source, { sqliteCopyPath, outputPath: bundlePath });
    expect(NodeFS.existsSync(sqliteCopyPath)).toBe(true);
    expect(NodeFS.existsSync(bundlePath)).toBe(true);
    expect(bundle.format).toBe("botvis-backup-v1");
    expect(bundle.accounts[0]?.credentialRef).toBe("keychain://botvis/claude-main");

    const target = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    const report = await restoreBackup(target, bundlePath);
    expect(report.validProjects).toEqual(["proj_valid"]);
    expect(report.missingProjects).toEqual(["proj_missing"]);
    expect(target.getProject("proj_missing")?.status).toBe("missing");
    expect(report.suspendedHighRiskRuns).toEqual(["run_active"]);
    expect(target.execution.getRun("run_active")?.status).toBe("paused");
    expect(target.inbox.getTask(activeTask.id)?.status).toBe("needs_user");
    expect(target.inbox.getTask(activeTask.id)?.needsAction).toBe(true);
    const restoredGlobalMem = target.governance.getBotMemory("mem_global_backup");
    expect(restoredGlobalMem?.scope).toBe("global");
    expect(restoredGlobalMem?.botId).toBeNull();
    expect(restoredGlobalMem?.sourceBotId).toBe("bot_1");

    source.close();
    target.close();
  });

  it("handles idempotency_keys tables created with composite (scope, key) or legacy (key) primary keys", async () => {
    const tmpDir = makeTempDir("botvis-idempotency-compat-");

    const compositeDbPath = NodePath.join(tmpDir, "composite.db");
    const compositeRaw = new NodeSqlite.DatabaseSync(compositeDbPath);
    compositeRaw.exec(`
      CREATE TABLE idempotency_keys (
        scope TEXT NOT NULL,
        key TEXT NOT NULL,
        operation TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        response TEXT NOT NULL,
        resource_type TEXT,
        resource_id TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        PRIMARY KEY (scope, key)
      );
    `);
    compositeRaw.close();

    const compositeStore = new BotvisProjectionsStore({
      dbPath: compositeDbPath,
      now: () => FIXED_NOW,
    });
    let compositeCalls = 0;
    const first = await compositeStore.idempotency.withIdempotency(
      "POST:/conversations/c1/messages:key-1",
      "conversation.message",
      async () => {
        compositeCalls += 1;
        return { response: { ok: true, count: compositeCalls }, statusCode: 201 };
      },
    );
    const second = await compositeStore.idempotency.withIdempotency(
      "POST:/conversations/c1/messages:key-1",
      "conversation.message",
      async () => {
        compositeCalls += 1;
        return { response: { ok: true, count: compositeCalls }, statusCode: 201 };
      },
    );
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.response).toEqual({ ok: true, count: 1 });
    expect(compositeCalls).toBe(1);
    compositeStore.idempotency.save({
      key: "POST:/conversations/c1/messages:key-1",
      operation: "conversation.message",
      statusCode: 200,
      response: { ok: true, count: 2 },
      resourceType: "conversation",
      resourceId: "c1",
      createdAt: FIXED_NOW.toISOString(),
      expiresAt: null,
    });
    expect(
      compositeStore.idempotency.get("POST:/conversations/c1/messages:key-1")?.statusCode,
    ).toBe(200);
    compositeStore.close();

    const legacyDbPath = NodePath.join(tmpDir, "legacy.db");
    const legacyRaw = new NodeSqlite.DatabaseSync(legacyDbPath);
    legacyRaw.exec(`
      CREATE TABLE idempotency_keys (
        key TEXT PRIMARY KEY,
        operation TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        response TEXT NOT NULL,
        resource_type TEXT,
        resource_id TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT
      );
    `);
    legacyRaw.close();

    const legacyStore = new BotvisProjectionsStore({
      dbPath: legacyDbPath,
      now: () => FIXED_NOW,
    });
    const legacyRes = await legacyStore.idempotency.withIdempotency(
      "legacy-key-1",
      "conversation.message",
      async () => ({ response: { ok: true }, statusCode: 201 }),
    );
    expect(legacyRes.replayed).toBe(false);
    expect(legacyStore.idempotency.get("legacy-key-1")?.statusCode).toBe(201);
    legacyStore.close();
  });
});
