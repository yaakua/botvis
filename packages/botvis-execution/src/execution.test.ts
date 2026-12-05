// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeSqlite from "node:sqlite";
import { describe, expect, it } from "vite-plus/test";
import {
  AccountBroker,
  AccountConcurrencyError,
  BudgetExceededError,
  createDefaultProviderRegistry,
  HandoffFailedError,
  HandoffService,
  KeychainService,
  LocalCliProviderAdapter,
  PlaintextSecretError,
  redactSecrets,
  redactString,
  SqliteExecutionPersistence,
  TaskOrchestrator,
  WorktreeLeaseConflictError,
  WorktreeLeaseManager,
  WorktreeWriteBlockedError,
} from "./index.ts";

const FIXED_BASE_MS = Date.parse("2026-05-01T10:00:00.000Z");

describe("@botvis/execution: Keychain, AccountBroker, WorktreeLease, Handoff, Orchestrator", () => {
  it("supports mock Keychain CRUD, secret redaction, and rejects plaintext credentialRefs", async () => {
    const keychain = new KeychainService({ mode: "mock" });
    const ref = "keychain://botvis/claude-primary";
    const secret = "sk-ant-api03-verysecretvalue123456";

    await keychain.setSecret(ref, secret);
    expect(await keychain.hasSecret(ref)).toBe(true);
    expect(await keychain.getSecret(ref)).toBe(secret);

    const textRedacted = redactString(`Auth: Bearer tok_supersecret999 and ${secret}`, [secret]);
    expect(textRedacted.redacted).not.toContain(secret);
    expect(textRedacted.redacted).not.toContain("tok_supersecret999");
    expect(textRedacted.excludedSecrets.length).toBeGreaterThanOrEqual(2);

    const objRedacted = redactSecrets({
      credentialRef: ref,
      apiKey: "sk-proj-rawsecretkey1234567890",
      nested: { note: `token=${secret}` },
    });
    expect(objRedacted.redacted.credentialRef).toBe(ref);
    expect(objRedacted.redacted.apiKey).toBe("[REDACTED]");
    expect(objRedacted.redacted.nested.note).not.toContain(secret);

    await expect(keychain.setSecret("sk-ant-plaintext1234567890", "val")).rejects.toBeInstanceOf(
      PlaintextSecretError,
    );
    expect(await keychain.deleteSecret(ref)).toBe(true);
    expect(await keychain.getSecret(ref)).toBeNull();
  });

  it("enforces AccountBroker concurrency limits, lease TTL/release, budgets, and failover", async () => {
    let clockMs = FIXED_BASE_MS;
    const now = () => new Date(clockMs);
    const db = new NodeSqlite.DatabaseSync(":memory:");
    const persistence = new SqliteExecutionPersistence(db);
    const keychain = new KeychainService({ mode: "mock" });
    const providers = createDefaultProviderRegistry();
    const broker = new AccountBroker({
      persistence,
      keychain,
      providerRegistry: providers,
      defaultLeaseTtlMs: 60_000,
      now,
    });

    expect(() =>
      broker.registerAccount({
        provider: "claude",
        displayName: "Bad",
        credentialRef: "sk-ant-plaintext1234567890",
      }),
    ).toThrow(PlaintextSecretError);

    const primary = broker.registerAccount({
      id: "acct_claude_1",
      provider: "claude",
      displayName: "Claude Primary",
      credentialRef: "keychain://botvis/claude-1",
      maxConcurrentRuns: 1,
      priority: 10,
    });
    const backup = broker.registerAccount({
      id: "acct_codex_1",
      provider: "codex",
      displayName: "Codex Backup",
      credentialRef: "keychain://botvis/codex-1",
      maxConcurrentRuns: 2,
      priority: 5,
    });

    const lease1 = broker.reserveLease({ accountId: primary.id, runId: "run_1", ttlMs: 10_000 });
    expect(() => broker.reserveLease({ accountId: primary.id, runId: "run_2" })).toThrow(
      AccountConcurrencyError,
    );

    clockMs += 15_000;
    expect(broker.cleanupExpiredLeases()).toBe(1);
    const lease2 = broker.reserveLease({ accountId: primary.id, runId: "run_2", ttlMs: 60_000 });
    expect(lease2.id).not.toBe(lease1.id);
    broker.releaseLease(lease2.id);

    broker.setBudgetPolicy({
      scope: "project",
      scopeId: "proj_1",
      limitUsd: 2.0,
      hardLimit: true,
      requireApprovalAboveUsd: 1.0,
    });
    const warnSel = await broker.selectAndReserveAccount({
      runId: "run_warn",
      provider: "claude",
      projectId: "proj_1",
      estimatedCostUsd: 1.2,
    });
    expect(warnSel.requiresApproval).toBe(true);
    broker.releaseLeasesForRun("run_warn");

    await expect(
      broker.selectAndReserveAccount({
        runId: "run_over",
        provider: "claude",
        projectId: "proj_1",
        estimatedCostUsd: 2.5,
      }),
    ).rejects.toBeInstanceOf(BudgetExceededError);

    broker.recordQuotaSnapshot({ accountId: primary.id, window: "session", remaining: 0 });
    const failover = await broker.selectFailoverCandidate({
      runId: "run_failover",
      failedAccountId: primary.id,
      failedProvider: "claude",
    });
    expect(failover.account.id).toBe(backup.id);
    expect(failover.provider).toBe("codex");
    db.close();
  });

  it("enforces WorktreeLeaseManager exclusive write locks and checkpoint write-blocking", () => {
    const db = new NodeSqlite.DatabaseSync(":memory:");
    const persistence = new SqliteExecutionPersistence(db);
    const manager = new WorktreeLeaseManager({ persistence, now: () => new Date(FIXED_BASE_MS) });

    const leaseA = manager.acquireLease({
      projectId: "p1",
      worktreeId: "wt1",
      runId: "run_a",
      taskId: "task_1",
    });
    expect(leaseA.writeBlocked).toBe(false);
    expect(() =>
      manager.acquireLease({
        projectId: "p1",
        worktreeId: "wt1",
        runId: "run_b",
        taskId: "task_2",
      }),
    ).toThrow(WorktreeLeaseConflictError);

    manager.assertCanWrite("p1", "wt1", "run_a");
    manager.blockWrites("p1", "wt1", "run_a");
    expect(() => manager.assertCanWrite("p1", "wt1", "run_a")).toThrow(WorktreeWriteBlockedError);

    manager.unblockWrites("p1", "wt1", "run_a");
    manager.assertCanWrite("p1", "wt1", "run_a");

    const transferred = manager.transferLease({
      projectId: "p1",
      worktreeId: "wt1",
      fromRunId: "run_a",
      toRunId: "run_b",
      toTaskId: "task_1",
    });
    expect(transferred.previousLease.releasedAt).not.toBeNull();
    expect(transferred.newLease.runId).toBe("run_b");
    expect(() => manager.assertCanWrite("p1", "wt1", "run_a")).toThrow(WorktreeWriteBlockedError);
    manager.assertCanWrite("p1", "wt1", "run_b");
    db.close();
  });

  it("executes Claude -> Codex handoff, same-provider native resume, idempotency, and failure rollback", async () => {
    const db = new NodeSqlite.DatabaseSync(":memory:");
    const keychain = new KeychainService({ mode: "mock" });
    const rawSecret = "sk-ant-handoffsecret9876543210";
    await keychain.setSecret("keychain://botvis/claude-h", rawSecret);
    await keychain.setSecret("keychain://botvis/codex-h", "sk-proj-codexsecret9876543210");

    const flaggedNeedsUser: string[] = [];
    const orchestrator = new TaskOrchestrator({
      db,
      keychain,
      now: () => new Date(FIXED_BASE_MS),
      hooks: {
        onTaskStatusChange: (e) => {
          if (e.status === "needs_user") flaggedNeedsUser.push(e.taskId);
        },
      },
    });
    orchestrator.accountBroker.registerAccount({
      id: "acct_claude",
      provider: "claude",
      displayName: "Claude",
      credentialRef: "keychain://botvis/claude-h",
      maxConcurrentRuns: 4,
    });
    orchestrator.accountBroker.registerAccount({
      id: "acct_codex",
      provider: "codex",
      displayName: "Codex",
      credentialRef: "keychain://botvis/codex-h",
      maxConcurrentRuns: 4,
    });

    const started = await orchestrator.startRun({
      taskId: "task_h1",
      projectId: "proj_h",
      worktreeId: "wt_h1",
      provider: "claude",
      goal: `Refactor API without leaking ${rawSecret}`,
      knownSecrets: [rawSecret],
    });
    expect(started.run.status).toBe("running");

    // Cross-provider handoff Claude -> Codex + idempotency
    const handoff1 = await orchestrator.handoffRun({
      handoffRequestId: "hreq_fixed_1",
      sourceRunId: started.run.id,
      targetProvider: "codex",
      trigger: "manual",
      knownSecrets: [rawSecret],
    });
    expect(handoff1.idempotentHit).toBe(false);
    expect(handoff1.handoff.mode).toBe("cross_provider_bundle");
    expect(handoff1.handoff.status).toBe("completed");
    expect(handoff1.sourceRun.status).toBe("handoff");
    expect(handoff1.targetRun?.provider).toBe("codex");
    expect(handoff1.targetRun?.continuesRunId).toBe(started.run.id);
    expect(JSON.stringify(handoff1.handoff.context)).not.toContain(rawSecret);

    const replay = await orchestrator.handoffRun({
      handoffRequestId: "hreq_fixed_1",
      sourceRunId: started.run.id,
      targetProvider: "codex",
    });
    expect(replay.idempotentHit).toBe(true);
    expect(replay.handoff.id).toBe(handoff1.handoff.id);

    // Monotonic RunEvent sequence across Run A -> Handoff -> Run B
    const timeline = orchestrator.listTaskTimeline("task_h1");
    for (let i = 1; i < timeline.length; i += 1) {
      expect(timeline[i]!.sequence).toBeGreaterThan(timeline[i - 1]!.sequence);
    }

    // Same-provider native resume (Codex -> Codex)
    const nativeHandoff = await orchestrator.handoffRun({
      handoffRequestId: "hreq_native_1",
      sourceRunId: handoff1.targetRun!.id,
      targetProvider: "codex",
      trigger: "manual",
    });
    expect(nativeHandoff.handoff.mode).toBe("native_resume");
    expect(nativeHandoff.targetRun?.nativeSessionId).toBe(handoff1.targetRun?.nativeSessionId);

    // Failure rollback restores source run and worktree lease
    await expect(
      orchestrator.handoffRun({
        handoffRequestId: "hreq_fail_1",
        sourceRunId: nativeHandoff.targetRun!.id,
        targetProvider: "claude",
        targetSimulateFailure: "start_failure",
      }),
    ).rejects.toBeInstanceOf(HandoffFailedError);

    const restoredSource = orchestrator.getRun(nativeHandoff.targetRun!.id);
    expect(restoredSource?.status).toBe("running");
    expect(() =>
      orchestrator.worktreeLeases.assertCanWrite("proj_h", "wt_h1", nativeHandoff.targetRun!.id),
    ).not.toThrow();
    expect(flaggedNeedsUser).toContain("task_h1");
    db.close();
  });

  it("handles 10 concurrent handoffs cleanly and supports orchestrator failover with requestId idempotency", async () => {
    const db = new NodeSqlite.DatabaseSync(":memory:");
    const keychain = new KeychainService({ mode: "mock" });
    const orchestrator = new TaskOrchestrator({ db, keychain, now: () => new Date(FIXED_BASE_MS) });

    orchestrator.accountBroker.registerAccount({
      id: "acct_c_pool",
      provider: "claude",
      displayName: "Claude Pool",
      credentialRef: "keychain://botvis/c-pool",
      maxConcurrentRuns: 12,
      priority: 10,
    });
    orchestrator.accountBroker.registerAccount({
      id: "acct_x_pool",
      provider: "codex",
      displayName: "Codex Pool",
      credentialRef: "keychain://botvis/x-pool",
      maxConcurrentRuns: 12,
      priority: 5,
    });

    const runs = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        orchestrator.startRun({
          taskId: `stress_task_${idx}`,
          projectId: "proj_stress",
          worktreeId: `wt_${idx}`,
          provider: "claude",
          goal: `Stress task ${idx}`,
        }),
      ),
    );

    const handoffs = await Promise.all(
      runs.map((r, idx) =>
        orchestrator.handoffRun({
          handoffRequestId: `stress_hreq_${idx}`,
          sourceRunId: r.run.id,
          targetProvider: "codex",
        }),
      ),
    );
    expect(handoffs).toHaveLength(10);
    expect(
      handoffs.every((h) => h.handoff.status === "completed" && h.targetRun?.provider === "codex"),
    ).toBe(true);
    expect(orchestrator.accountBroker.listActiveLeases("acct_c_pool")).toHaveLength(0);
    expect(orchestrator.accountBroker.listActiveLeases("acct_x_pool")).toHaveLength(10);

    // Failover + requestId idempotency
    const claudeAdapter = orchestrator.providers.require("claude") as LocalCliProviderAdapter;
    claudeAdapter.setSimulatedFailure("quota_exhausted", "acct_c_pool");
    const failoverRun = await orchestrator.startRun({
      requestId: "req_failover_idem",
      taskId: "task_failover",
      projectId: "proj_f",
      worktreeId: "wt_f",
      provider: "claude",
      goal: "Auto failover run",
      autoFailover: true,
    });
    expect(failoverRun.failoverAttempted).toBe(true);
    expect(failoverRun.run.provider).toBe("codex");
    expect(failoverRun.idempotentHit).toBe(false);

    const idemHit = await orchestrator.startRun({
      requestId: "req_failover_idem",
      taskId: "task_failover",
      projectId: "proj_f",
      worktreeId: "wt_f",
      provider: "claude",
      goal: "Auto failover run",
    });
    expect(idemHit.idempotentHit).toBe(true);
    expect(idemHit.run.id).toBe(failoverRun.run.id);

    // Lifecycle pause -> resume -> complete
    const paused = await orchestrator.pauseRun(failoverRun.run.id);
    expect(paused.status).toBe("paused");
    const resumed = await orchestrator.resumeRun(failoverRun.run.id, "Continue");
    expect(resumed.status).toBe("running");
    const completed = await orchestrator.completeRun(failoverRun.run.id, "All done");
    expect(completed.status).toBe("completed");
    expect(orchestrator.worktreeLeases.getActiveLease("proj_f", "wt_f")).toBeNull();
    db.close();
  });
});

// Touch HandoffService type export for barrel coverage
void HandoffService;
