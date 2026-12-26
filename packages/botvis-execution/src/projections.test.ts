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
  type BotMemoryEntry,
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

    const batchDismiss = store.inbox.batchTaskAction({
      action: "dismiss_attention",
      taskIds: [failedId, approvalId, blockedId],
      userId: "user-1",
    });
    expect(batchDismiss.succeeded).toBe(1);
    expect(batchDismiss.failed).toBe(2);
    expect(store.inbox.getTask(failedId)?.status).toBe("failed");
    expect(store.inbox.getTask(failedId)?.needsAction).toBe(false);
    expect(batchDismiss.items.find((i) => i.taskId === approvalId)?.status).toBe("invalid_state");
    expect(batchDismiss.items.find((i) => i.taskId === blockedId)?.status).toBe("invalid_state");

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

    const cancelledId = byStatus.get("queued")!;
    const batchRetryCancelled = store.inbox.batchTaskAction({
      action: "retry",
      taskIds: [cancelledId],
    });
    expect(batchRetryCancelled.succeeded).toBe(1);
    expect(store.inbox.getTask(cancelledId)?.status).toBe("queued");

    store.inbox.batchTaskAction({
      action: "cancel",
      taskIds: [cancelledId],
    });
    const batchDelete = store.inbox.batchTaskAction({
      action: "delete",
      taskIds: [cancelledId, doneId, "missing_id"],
    });
    expect(batchDelete.succeeded).toBe(2);
    expect(batchDelete.failed).toBe(1);
    expect(store.inbox.getTask(cancelledId)).toBeNull();
    expect(store.inbox.getTask(doneId)).toBeNull();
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
    expect(first.rootTask?.scope).toBe("bot");
    expect(first.rootTask?.primaryProjectId).toBeNull();
    expect(first.childTasks).toHaveLength(0);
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

    // Reconcile terminal or inactive active occurrences so concurrencyPolicy=skip is never deadlocked
    const dueOcc = due[0]!.triggeredOccurrences[0]!;
    const reconciled = store.schedules.reconcileActiveOccurrences(sched.id, {
      isTaskActive: () => false,
      reason: "Stale occurrence cleared",
    });
    expect(reconciled).toHaveLength(1);
    expect(reconciled[0]?.id).toBe(dueOcc.id);
    expect(reconciled[0]?.status).toBe("failed");

    // Manual trigger after reconciliation succeeds and uses unique dedupe keys within the same minute
    const manual1 = store.schedules.triggerSchedule(sched.id, {
      scheduledAt: "2026-05-01T15:05:10.000Z",
      now: new Date("2026-05-01T15:05:10.000Z"),
      manual: true,
    });
    expect(manual1.skipped).toBe(false);
    expect(manual1.deduplicated).toBe(false);
    // Completing the root task directly should auto-reconcile the occurrence on the next trigger
    store.inbox.updateTaskStatus(manual1.rootTask!.id, "in_progress");
    store.inbox.updateTaskStatus(manual1.rootTask!.id, "to_verify");
    store.inbox.updateTaskStatus(manual1.rootTask!.id, "done");
    const manual2 = store.schedules.triggerSchedule(sched.id, {
      scheduledAt: "2026-05-01T15:05:20.000Z",
      now: new Date("2026-05-01T15:05:20.000Z"),
      manual: true,
    });
    expect(manual2.skipped).toBe(false);
    expect(manual2.deduplicated).toBe(false);
    expect(manual2.occurrence.id).not.toBe(manual1.occurrence.id);

    // Retrying an existing failed occurrence reuses the same occurrence & rootTask in-place
    store.schedules.updateOccurrenceStatus(
      manual2.occurrence.id,
      "failed",
      "No eligible account available",
    );
    store.inbox.updateTaskStatus(manual2.rootTask!.id, "in_progress");
    store.inbox.updateTaskStatus(manual2.rootTask!.id, "failed", {
      reason: "No eligible account available",
    });
    const beforeCount = store.schedules.listScheduleOccurrences(sched.id, 50).length;
    const retried = store.schedules.triggerSchedule(sched.id, {
      occurrenceId: manual2.occurrence.id,
      now: new Date("2026-05-01T15:06:00.000Z"),
      manual: true,
    });
    expect(retried.skipped).toBe(false);
    expect(retried.deduplicated).toBe(false);
    expect(retried.occurrence.id).toBe(manual2.occurrence.id);
    expect(retried.rootTask?.id).toBe(manual2.rootTask?.id);
    expect(retried.rootTask?.status).toBe("queued");
    expect(retried.occurrence.status).toBe("running");
    expect(retried.occurrence.error).toBeNull();
    expect(store.schedules.listScheduleOccurrences(sched.id, 50)).toHaveLength(beforeCount);

    // Transitioning a failed occurrence back to running clears its error, and reconciling
    // promotes a failed occurrence to completed once its backing rootTask is done.
    store.schedules.updateOccurrenceStatus(retried.occurrence.id, "failed", "HTTP 403");
    const resumed = store.schedules.updateOccurrenceStatus(retried.occurrence.id, "running");
    expect(resumed.status).toBe("running");
    expect(resumed.error).toBeNull();
    store.schedules.updateOccurrenceStatus(retried.occurrence.id, "failed", "HTTP 403");
    store.inbox.updateTaskStatus(retried.rootTask!.id, "in_progress");
    store.inbox.updateTaskStatus(retried.rootTask!.id, "to_verify");
    store.inbox.updateTaskStatus(retried.rootTask!.id, "done");
    const recovered = store.schedules.reconcileActiveOccurrences(sched.id);
    expect(
      recovered.some((occ) => occ.id === retried.occurrence.id && occ.status === "completed"),
    ).toBe(true);
    const afterRecover = store.schedules.getScheduleOccurrence(retried.occurrence.id);
    expect(afterRecover?.status).toBe("completed");
    expect(afterRecover?.error).toBeNull();

    // Date-range & includeActive filtering for on-demand mobile history loading
    store.schedules.upsertOccurrenceRow({
      id: "occ_range_old_done",
      scheduleId: sched.id,
      botId: "bot_sched",
      dedupeKey: "range:old:done",
      rootTaskId: "task_range_old_done",
      scheduledAt: "2026-04-30T10:00:00.000Z",
      startedAt: "2026-04-30T10:00:00.000Z",
      completedAt: "2026-04-30T10:01:00.000Z",
      status: "completed",
      error: null,
    });
    store.schedules.upsertOccurrenceRow({
      id: "occ_range_old_running",
      scheduleId: sched.id,
      botId: "bot_sched",
      dedupeKey: "range:old:running",
      rootTaskId: "task_range_old_running",
      scheduledAt: "2026-04-30T23:55:00.000Z",
      startedAt: "2026-04-30T23:55:00.000Z",
      completedAt: null,
      status: "running",
      error: null,
    });
    const todayAndActive = store.schedules.listScheduleOccurrences(sched.id, 50, {
      since: "2026-05-01T00:00:00.000Z",
      includeActive: true,
    });
    expect(todayAndActive.some((occ) => occ.id === "occ_range_old_running")).toBe(true);
    expect(todayAndActive.some((occ) => occ.id === "occ_range_old_done")).toBe(false);

    const earlierWindow = store.schedules.listScheduleOccurrences(sched.id, 50, {
      since: "2026-04-25T00:00:00.000Z",
      until: "2026-05-01T00:00:00.000Z",
    });
    expect(earlierWindow.map((occ) => occ.id)).toEqual([
      "occ_range_old_running",
      "occ_range_old_done",
    ]);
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

    const product = source.ontology.upsertEntity({ name: "Release engineering", kind: "concept" });
    source.governance.saveBotMemory({
      id: "mem_global_backup",
      topics: ["Build", "Release/iOS"],
      scope: "global",
      recallMode: "on_demand",
      sourceBotId: "bot_1",
      sourceRef: "manual",
      contentRef: "inline:global",
      content: "Always run typecheck before merging",
      category: "constraint",
      userLocked: true,
      createdBy: "user",
    });

    source.ontology.linkMemoryToEntity("mem_global_backup", product.id, "constraint");
    const removed = source.governance.saveBotMemory({
      botId: "bot_1",
      scope: "bot",
      sourceRef: "turn:removed",
      contentRef: "inline:a",
      content: "No longer wanted",
    });
    source.governance.deleteBotMemory(removed.id);
    source.ontology.updateEntity(product.id, { status: "archived" });
    source.ontology.upsertEntity({ name: "Not referenced", kind: "concept" });
    const sqliteCopyPath = NodePath.join(tmpDir, "backup.sqlite");
    const bundlePath = NodePath.join(tmpDir, "backup.json");
    const bundle = await exportBackup(source, { sqliteCopyPath, outputPath: bundlePath });
    expect(NodeFS.existsSync(sqliteCopyPath)).toBe(true);
    expect(NodeFS.existsSync(bundlePath)).toBe(true);
    expect(bundle.format).toBe("botvis-backup-v1");
    expect(bundle.memoryEntities?.map((entity) => entity.id)).toEqual([product.id]);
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
    expect(restoredGlobalMem?.recallMode).toBe("on_demand");
    expect(restoredGlobalMem?.topics).toEqual(["Build", "Release/iOS"]);
    expect(restoredGlobalMem?.linkedEntityIds).toEqual([product.id]);
    expect(target.ontology.getEntity(product.id)?.name).toBe(product.name);
    expect(target.ontology.listMemoryEntityLinks()).toMatchObject([{ role: "constraint" }]);
    expect(
      target.governance.memoryHistoryGuard()({
        botId: "bot_1",
        scope: "bot",
        projectId: null,
        sourceRefs: ["turn:other"],
        content: "No longer wanted",
        category: "fact",
      }),
    ).toBe("skip");

    source.close();
    target.close();
  });

  it("keeps topic and entity links atomic across edits, promotions and removals", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    const { governance, ontology } = store;
    const entity = ontology.upsertEntity({ name: "Build host", kind: "environment" });
    const other = ontology.upsertEntity({ name: "App Store", kind: "concept" });
    const mem = governance.saveBotMemory({
      id: "shared",
      scope: "bot",
      botId: "writer",
      content: "Release on Friday",
      sourceRef: "chat",
      contentRef: "local",
      topics: [" 发布 / iOS ", "发布/iOS", "流程/复核"],
      linkedEntityIds: [entity.id, entity.id],
    });
    expect(mem).toMatchObject({ topics: ["发布/iOS", "流程/复核"], linkedEntityIds: [entity.id] });
    ontology.linkMemoryToEntity(mem.id, entity.id, "context");
    const patch = {
      content: "Check login",
      topics: ["认证"],
      linkedEntityIds: [entity.id, other.id],
    };
    expect(() =>
      governance.updateBotMemory(mem.id, { ...patch, linkedEntityIds: ["missing"] }),
    ).toThrow(/not found/);
    expect(() => governance.updateBotMemory(mem.id, { ...patch, topics: [".."] })).toThrow(
      /Invalid memory topic/,
    );
    expect(governance.getBotMemory(mem.id)).toEqual(mem);
    const blocked = ontology.upsertEntity({
      name: "Archived",
      kind: "concept",
      status: "archived",
    });
    expect(() =>
      governance.updateBotMemory(mem.id, { ...patch, linkedEntityIds: [blocked.id] }),
    ).toThrow(/not active/);
    expect(() =>
      governance.updateBotMemory(mem.id, {
        ...patch,
        summary: "sk-ant-api03-1234567890abcdefghijklmnop",
      }),
    ).toThrow(PlaintextSecretError);
    expect(governance.getBotMemory(mem.id)).toEqual(mem);
    const edited = governance.updateBotMemory(mem.id, patch);
    expect(edited).toMatchObject({ ...patch, summary: patch.content });
    expect(ontology.listMemoryEntityLinks({ entityId: entity.id })[0]?.role).toBe("context");
    const promoted = governance.promoteBotMemory(mem.id, { targetScope: "global" }).memory!;
    expect(promoted.topics).toEqual(["认证"]);
    expect(ontology.listMemoryEntityLinks({ memoryId: promoted.id })).toEqual(
      expect.arrayContaining([expect.objectContaining({ entityId: entity.id, role: "context" })]),
    );
    const old = "Old release info ".repeat(9).trim();
    governance.updateBotMemory(mem.id, { summary: old.slice(0, 80), content: old });
    expect(governance.updateBotMemory(mem.id, { content: "Check login" }).summary).toBe(
      "Check login",
    );
    expect(
      governance.updateBotMemory(mem.id, { content: "New release", summary: "" }).summary,
    ).toBe("New release");
    governance.updateBotMemory(mem.id, { summary: "Custom title" });
    expect(
      governance.updateBotMemory(mem.id, {
        content: "Another update",
        topics: [],
        linkedEntityIds: [],
      }),
    ).toMatchObject({ summary: "Custom title", topics: [], linkedEntityIds: [] });
    const forgotten = governance.updateBotMemory(promoted.id, { status: "forgotten" });
    expect(forgotten).toMatchObject({ topics: [], linkedEntityIds: [] });
    expect(() => ontology.linkMemoryToEntity(promoted.id, entity.id)).toThrow(/active/);
    expect(ontology.listMemoryEntityLinks()).toEqual([]);
    expect(store.sqliteHandle.prepare("SELECT * FROM memory_topic_links").all()).toEqual([]);
    store.close();
  });

  it("limits on-demand bodies in summary reads while keeping full metadata and locked constraints", () => {
    const store = new BotvisProjectionsStore({ now: () => FIXED_NOW });
    const { governance } = store;
    const content = "部署".repeat(80) + " excluded tail";
    const shared = {
      scope: "global" as const,
      content,
      sourceRef: "manual",
      contentRef: "inline",
      topics: ["发布/iOS"],
      summary: "Summary",
    };
    const fact = governance.saveBotMemory(shared);
    const inline = governance.saveBotMemory({ ...shared, contentRef: content });
    const preference = governance.saveBotMemory({ ...shared, category: "preference" });
    const pinned = governance.saveBotMemory({ ...shared, recallMode: "always" });
    const demand = governance.saveBotMemory({
      ...shared,
      category: "preference",
      recallMode: "on_demand",
    });
    const locked = governance.saveBotMemory({
      ...shared,
      category: "constraint",
      userLocked: true,
      recallMode: "on_demand",
    });
    const summaries = governance.listBotMemories({ scope: "global", summariesOnly: true });
    expect(summaries.find((item) => item.id === inline.id)?.contentRef).not.toContain(
      "excluded tail",
    );
    for (const entry of [fact, preference, demand]) {
      expect(summaries.find((item) => item.id === entry.id)).toEqual({
        ...entry,
        content: content.slice(0, 96),
      });
    }
    for (const entry of [pinned, locked]) {
      expect(summaries.find((item) => item.id === entry.id)).toEqual(entry);
    }
    expect(
      governance.listBotMemories({ scope: "global" }).every((item) => item.content === content),
    ).toBe(true);
    store.close();
  });

  it("notifies mirrors only after the outer commit, including ontology and bot deletions", () => {
    const dbPath = NodePath.join(makeTempDir("botvis-links-"), "state.db");
    const store = new BotvisProjectionsStore({ dbPath, now: () => FIXED_NOW });
    const peer = new BotvisProjectionsStore({ dbPath, now: () => FIXED_NOW });
    const { governance, ontology, database } = store;
    const bot = store.saveBot({ id: "writer", name: "Writer", enabled: true });
    const entity = ontology.upsertEntity({ name: "iOS", kind: "concept" });
    const seen: BotMemoryEntry[] = [];
    const unsubscribe = store.onMemoriesChanged((entries) => seen.push(...entries));
    const memory = governance.autoRecordRoutineMemory({
      scope: "bot",
      botId: bot.id,
      content: "Release on Friday",
    }).recorded!;
    expect(seen.splice(0)).toEqual([memory]);
    database.transaction(() => {
      governance.updateBotMemory(memory.id, { topics: ["发布/iOS"] });
      expect(peer.governance.getBotMemory(memory.id)?.topics).toEqual([]);
      expect(() =>
        database.transaction(() => {
          governance.updateBotMemory(memory.id, { topics: ["discard"] });
          throw new Error("cancel");
        }),
      ).toThrow("cancel");
      ontology.linkMemoryToEntity(memory.id, entity.id, "context");
      expect(seen).toEqual([]);
    });
    expect(seen.splice(0)).toEqual([peer.governance.getBotMemory(memory.id)]);
    expect(() =>
      database.transaction(() => {
        ontology.deleteEntity(entity.id);
        governance.deleteBotMemory(memory.id);
        throw new Error("rollback");
      }),
    ).toThrow("rollback");
    expect(seen).toEqual([]);
    ontology.unlinkMemoryFromEntity(memory.id, entity.id);
    ontology.linkMemoryToEntity(memory.id, entity.id);
    ontology.deleteEntity(entity.id);
    expect(seen.splice(0).map((m) => m.linkedEntityIds)).toEqual([[], [entity.id], []]);
    const second = ontology.upsertEntity({ name: "Staging", kind: "environment" });
    ontology.linkMemoryToEntity(memory.id, second.id);
    const global = governance.promoteBotMemory(memory.id, { targetScope: "global" }).memory!;
    const shared = governance.promoteBotMemory(memory.id, {
      targetScope: "project",
      targetProjectId: "app",
    }).memory!;
    seen.length = 0;
    store.deleteBot(bot.id);
    expect(seen).toMatchObject([
      { id: memory.id, status: "forgotten", botId: bot.id },
      { id: shared.id, status: "forgotten", botId: bot.id },
      { id: shared.id, status: "active", botId: null },
    ]);
    expect(peer.governance.getBotMemory(shared.id)).toMatchObject({
      botId: null,
      sourceBotId: bot.id,
      linkedEntityIds: [second.id],
      topics: ["发布/iOS"],
    });
    expect(peer.governance.getBotMemory(memory.id)).toBeNull();
    expect(peer.governance.getBotMemory(global.id)?.topics).toEqual(["发布/iOS"]);
    unsubscribe();
    governance.deleteBotMemory(global.id);
    governance.deleteBotMemory(shared.id);
    expect(seen).toHaveLength(3);
    expect(ontology.listMemoryEntityLinks()).toEqual([]);
    expect(store.sqliteHandle.prepare("SELECT * FROM memory_topic_links").all()).toEqual([]);
    peer.close();
    store.close();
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

  it("upserts/merges botvis_thread_turn_context, migrates cleanly, and queries listTasksForThread", () => {
    let clockMs = Date.parse("2026-05-01T10:00:00.000Z");
    const tmpDir = makeTempDir("botvis-thread-turn-ctx-");
    const dbPath = NodePath.join(tmpDir, "legacy-v1.db");

    // Seed a legacy DB missing botvis_thread_turn_context to prove migration safety.
    const raw = new NodeSqlite.DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations (version, applied_at) VALUES (1, '2026-04-01T00:00:00.000Z');
    `);
    raw.close();

    const store = new BotvisProjectionsStore({
      dbPath,
      now: () => new Date(clockMs),
    });

    const first = store.inbox.upsertThreadTurnContext({
      threadId: "thread-1",
      messageId: "msg-1",
      botId: "bot-default",
      patch: {
        dispatchedTaskIds: ["task-1", "task-2"],
        citations: [
          {
            id: "mem-1",
            scope: "global",
            summary: "Use TypeScript strict mode",
            content: "Always keep strict mode on",
          },
        ],
        projectHints: [{ id: "proj-a", name: "Alpha", workspaceRoot: "/repo/a" }],
      },
    });
    expect(first.createdAt).toBe("2026-05-01T10:00:00.000Z");
    expect(first.updatedAt).toBe("2026-05-01T10:00:00.000Z");
    expect(first.dispatchedTaskIds).toEqual(["task-1", "task-2"]);

    clockMs += 5_000;
    const merged = store.inbox.upsertThreadTurnContext({
      threadId: "thread-1",
      messageId: "msg-1",
      projectId: "proj-a",
      patch: {
        dispatchedTaskIds: ["task-2", "task-3"],
        citations: [
          {
            id: "mem-1",
            scope: "global",
            summary: "Updated summary",
            content: "Always keep strict mode on",
          },
          {
            id: "mem-2",
            scope: "project",
            summary: "Test via vp",
            content: "Use vp test run",
            projectId: "proj-a",
          },
        ],
        projectAction: {
          title: "Run lint",
          taskPrompt: "Run lint in Alpha",
          selectionMode: "single",
          suggestedProjectIds: ["proj-a"],
          status: "pending",
        },
      },
    });

    expect(merged.createdAt).toBe("2026-05-01T10:00:00.000Z");
    expect(merged.updatedAt).toBe("2026-05-01T10:00:05.000Z");
    expect(merged.botId).toBe("bot-default");
    expect(merged.projectId).toBe("proj-a");
    expect(merged.dispatchedTaskIds).toEqual(["task-1", "task-2", "task-3"]);
    expect(merged.citations).toHaveLength(2);
    expect(merged.citations?.[0]?.summary).toBe("Updated summary");
    expect(merged.projectHints).toEqual([
      { id: "proj-a", name: "Alpha", workspaceRoot: "/repo/a" },
    ]);
    expect(merged.projectAction?.status).toBe("pending");

    clockMs += 5_000;
    store.inbox.upsertThreadTurnContext({
      threadId: "thread-1",
      messageId: "msg-2",
      patch: {
        memoryProposalIds: ["prop-1"],
      },
    });

    const contexts = store.inbox.listThreadTurnContexts("thread-1");
    expect(contexts.map((c) => c.messageId)).toEqual(["msg-1", "msg-2"]);
    expect(store.inbox.listThreadTurnContexts("thread-1", 1)).toHaveLength(1);

    // listTasksForThread should match metadata.sourceThreadId OR conversationId, newest first.
    clockMs = Date.parse("2026-05-01T11:00:00.000Z");
    const tOldThread = store.inbox.createTask({
      title: "Older thread task",
      metadata: { sourceThreadId: "thread-1" },
    });
    clockMs += 1_000;
    store.inbox.createTask({
      title: "Unrelated task",
      primaryProjectId: "proj-a",
      metadata: { sourceThreadId: "other-thread" },
    });
    clockMs += 1_000;
    const tConv = store.inbox.createTask({
      title: "Conversation task",
      sourceConversationId: "conv-1",
    });
    clockMs += 1_000;
    const tNewThread = store.inbox.createTask({
      title: "Newer thread task",
      metadata: { sourceThreadId: "thread-1" },
    });

    const listed = store.inbox.listTasksForThread("thread-1", "conv-1", "proj-a");
    expect(listed.map((t) => t.id)).toEqual([tNewThread.id, tConv.id, tOldThread.id]);

    store.close();
  });

  it("lists bots ordered by createdAt descending so newly added bots appear first", () => {
    let clockMs = Date.parse("2026-05-01T10:00:00.000Z");
    const store = new BotvisProjectionsStore({ now: () => new Date(clockMs) });

    store.saveBot({ id: "bot-alpha", name: "Alpha", enabled: true });
    clockMs += 1_000;
    store.saveBot({ id: "bot-zeta", name: "Zeta", enabled: true });
    clockMs += 1_000;
    store.saveBot({ id: "bot-beta", name: "Beta", enabled: true });

    expect(store.listBots().map((b) => b.id)).toEqual(["bot-beta", "bot-zeta", "bot-alpha"]);

    // Updating an older bot must preserve its createdAt and not move it ahead of newer bots.
    clockMs += 5_000;
    store.updateBot("bot-alpha", { description: "Updated" });
    expect(store.listBots().map((b) => b.id)).toEqual(["bot-beta", "bot-zeta", "bot-alpha"]);

    store.close();
  });

  it("extracts latest non-status conversation previews without reading full message rows", () => {
    let clockMs = Date.parse("2026-05-01T12:00:00.000Z");
    const store = new BotvisProjectionsStore({ now: () => new Date(clockMs) });
    const convA = store.inbox.createConversation({ title: "Conv A", botId: "bot-a" });
    const convB = store.inbox.createConversation({ title: "Conv B", botId: "bot-b" });

    store.inbox.addConversationMessage({
      conversationId: convA.id,
      senderType: "user",
      senderId: "local-user",
      kind: "text",
      content: "  hello\n\tworld  ",
    });
    clockMs += 1_000;
    store.inbox.addConversationMessage({
      conversationId: convA.id,
      senderType: "bot",
      senderId: "bot-a",
      kind: "text",
      content: "x".repeat(260),
    });
    clockMs += 1_000;
    store.inbox.addConversationMessage({
      conversationId: convA.id,
      senderType: "bot",
      senderId: "bot-a",
      kind: "status",
      content: "Running step...",
    });
    store.inbox.addConversationMessage({
      conversationId: convB.id,
      senderType: "bot",
      senderId: "bot-b",
      kind: "handoff_event",
      content: "delegated",
    });

    const previews = store.inbox.getLatestConversationMessagePreviews([convA.id, convB.id]);
    const previewA = previews.get(convA.id);
    expect(previewA).toBeDefined();
    expect(previewA?.role).toBe("assistant");
    expect(previewA?.preview).toBe(`${"x".repeat(220)}…`);
    expect(previews.has(convB.id)).toBe(false);

    store.close();
  });
});
