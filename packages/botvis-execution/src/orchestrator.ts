// @effect-diagnostics globalDate:off
import type * as NodeSqlite from "node:sqlite";
import { id } from "./id.ts";
import { KeychainService, redactSecrets, redactString } from "./keychain.ts";
import { AccountBroker, type AccountSelectionResult } from "./account-broker.ts";
import { HandoffService, type HandoffRequest, type HandoffResult } from "./handoff-service.ts";
import type { ControllableProviderAdapter, ProviderRegistry } from "./providers/adapter.ts";
import {
  createDefaultProviderRegistry,
  LocalCliProviderAdapter,
} from "./providers/local-cli-provider.ts";
import { WorktreeLeaseManager } from "./worktree-lease.ts";
import {
  MemoryExecutionPersistence,
  SqliteExecutionPersistence,
  type AccountLease,
  type ExecutionArtifact,
  type ExecutionPersistence,
  type HandoffRecord,
  type ProviderCapabilities,
  type ProviderExecutionMode,
  type ProviderHealth,
  type Run,
  type RunErrorCode,
  type RunEvent,
  type RunEventType,
  type RunStatus,
  type WorktreeLease,
} from "./types.ts";

export interface ExecutionAuditRecord {
  id: string;
  action: string;
  actor: string;
  taskId: string;
  runId: string | null;
  handoffId: string | null;
  projectId: string | null;
  worktreeId: string | null;
  provider: string | null;
  accountId: string | null;
  model: string | null;
  status: "ok" | "failed";
  detail: Record<string, unknown>;
  occurredAt: string;
}

export interface OrchestratorHooks {
  onTaskStatusChange?:
    | ((event: {
        taskId: string;
        status: "queued" | "in_progress" | "needs_user" | "to_verify" | "failed" | "cancelled";
        runId?: string | undefined;
        reason?: string | undefined;
      }) => void | Promise<void>)
    | undefined;
  onRunEvent?: ((event: RunEvent) => void | Promise<void>) | undefined;
  onHandoff?: ((record: HandoffRecord) => void | Promise<void>) | undefined;
  onAudit?: ((record: ExecutionAuditRecord) => void | Promise<void>) | undefined;
}

export interface TaskOrchestratorOptions {
  /** Optional node:sqlite DatabaseSync instance; creates SqliteExecutionPersistence automatically. */
  db?: NodeSqlite.DatabaseSync | undefined;
  persistence?: ExecutionPersistence | undefined;
  keychain?: KeychainService | undefined;
  providerRegistry?: ProviderRegistry | undefined;
  accountBroker?: AccountBroker | undefined;
  worktreeLeaseManager?: WorktreeLeaseManager | undefined;
  handoffService?: HandoffService | undefined;
  hooks?: OrchestratorHooks | undefined;
  now?: (() => Date) | undefined;
}

export interface OrchestratorStartRunInput {
  requestId?: string | undefined;
  taskId: string;
  conversationId?: string | null | undefined;
  projectId?: string | null | undefined;
  worktreeId?: string | null | undefined;
  workspacePath?: string | null | undefined;
  workspaceId?: string | undefined;
  botId?: string | undefined;
  provider?: string | undefined;
  preferredAccountId?: string | undefined;
  excludeAccountIds?: string[] | undefined;
  model?: string | undefined;
  requiredTools?: string[] | undefined;
  goal: string;
  acceptanceCriteria?: string[] | undefined;
  userConstraints?: string[] | undefined;
  permissionMode?: string | undefined;
  estimatedCostUsd?: number | undefined;
  executionMode?: ProviderExecutionMode | undefined;
  autoComplete?: boolean | undefined;
  autoFailover?: boolean | undefined;
  simulateFailure?: RunErrorCode | null | undefined;
  knownSecrets?: string[] | undefined;
  actor?: string | undefined;
}

export interface OrchestratorStartRunResult {
  run: Run;
  accountLease: AccountLease;
  worktreeLease: WorktreeLease | null;
  events: RunEvent[];
  budgetWarnings: string[];
  requiresApproval: boolean;
  failoverAttempted: boolean;
  idempotentHit: boolean;
}

/**
 * Coordinates the Botvis Execution Plane:
 * AccountBroker + WorktreeLeaseManager + ProviderRegistry + HandoffService + RunEvent timeline.
 */
export class TaskOrchestrator {
  readonly persistence: ExecutionPersistence;
  readonly keychain: KeychainService;
  readonly providers: ProviderRegistry;
  readonly accountBroker: AccountBroker;
  readonly worktreeLeases: WorktreeLeaseManager;
  readonly handoffService: HandoffService;
  private readonly hooks: OrchestratorHooks;
  private readonly now: () => Date;

  constructor(options: TaskOrchestratorOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.hooks = options.hooks ?? {};
    this.persistence =
      options.persistence ??
      (options.db ? new SqliteExecutionPersistence(options.db) : new MemoryExecutionPersistence());
    this.keychain = options.keychain ?? new KeychainService();
    this.providers = options.providerRegistry ?? createDefaultProviderRegistry();
    this.accountBroker =
      options.accountBroker ??
      new AccountBroker({
        persistence: this.persistence,
        keychain: this.keychain,
        providerRegistry: this.providers,
        now: this.now,
      });
    this.worktreeLeases =
      options.worktreeLeaseManager ??
      new WorktreeLeaseManager({
        persistence: this.persistence,
        now: this.now,
      });
    this.handoffService =
      options.handoffService ??
      new HandoffService({
        persistence: this.persistence,
        accountBroker: this.accountBroker,
        worktreeLeaseManager: this.worktreeLeases,
        providerRegistry: this.providers,
        keychain: this.keychain,
        onRunEvent: (evt) => this.hooks.onRunEvent?.(evt),
        onHandoffStateChange: (rec) => this.hooks.onHandoff?.(rec),
        onTaskFlaggedNeedsUser: async ({ taskId, runId, reason }) => {
          await this.hooks.onTaskStatusChange?.({
            taskId,
            status: "needs_user",
            runId,
            reason,
          });
        },
        now: this.now,
      });
  }

  private async emitAudit(record: Omit<ExecutionAuditRecord, "id" | "occurredAt">): Promise<void> {
    if (!this.hooks.onAudit) return;
    const safeDetail = redactSecrets(record.detail, this.keychain.getKnownMockSecrets()).redacted;
    await this.hooks.onAudit({
      ...record,
      id: id("audit"),
      detail: safeDetail,
      occurredAt: this.now().toISOString(),
    });
  }

  private async recordRunEvent(params: {
    run: Run;
    type: RunEventType;
    message: string;
    payload?: Record<string, unknown> | undefined;
    handoffId?: string | null | undefined;
    knownSecrets?: readonly string[] | undefined;
  }): Promise<RunEvent> {
    const secrets = [...(params.knownSecrets ?? []), ...this.keychain.getKnownMockSecrets()];
    const safeMsg = redactString(params.message, secrets).redacted;
    const safePayload = redactSecrets(params.payload ?? {}, secrets).redacted;
    const seq = this.persistence.nextEventSequence(params.run.taskId, params.run.conversationId);
    const event: RunEvent = {
      id: id("revt"),
      runId: params.run.id,
      taskId: params.run.taskId,
      conversationId: params.run.conversationId,
      handoffId: params.handoffId ?? null,
      sequence: seq,
      type: params.type,
      provider: params.run.provider,
      accountId: params.run.accountId,
      message: safeMsg,
      payload: safePayload,
      occurredAt: this.now().toISOString(),
    };
    this.persistence.saveRunEvent(event);
    await this.hooks.onRunEvent?.(event);
    return event;
  }

  private async syncAdapterEvents(
    run: Run,
    knownSecrets: readonly string[] = [],
  ): Promise<RunEvent[]> {
    const adapter = this.providers.get(run.provider);
    if (!(adapter instanceof LocalCliProviderAdapter)) return [];

    const existingCount = this.persistence.listRunEvents({ runId: run.id }).length;
    const buffered = adapter.getBufferedEvents(run.id);
    const recorded: RunEvent[] = [];

    for (let i = Math.max(0, existingCount - 1); i < buffered.length; i += 1) {
      const evt = buffered[i];
      if (!evt) continue;
      const already = this.persistence
        .listRunEvents({ runId: run.id })
        .some((e) => e.payload?.adapterEventId === evt.id);
      if (already) continue;
      const saved = await this.recordRunEvent({
        run,
        type: evt.type,
        message: evt.message ?? evt.type,
        payload: { ...evt.payload, adapterEventId: evt.id },
        knownSecrets,
      });
      recorded.push(saved);
    }

    return recorded;
  }

  async startRun(input: OrchestratorStartRunInput): Promise<OrchestratorStartRunResult> {
    if (input.requestId) {
      const existing = this.persistence.getRunByRequestId(input.requestId);
      if (existing) {
        const leases = this.persistence.listAccountLeases({ runId: existing.id });
        const wtLeases = this.persistence.listWorktreeLeases({ runId: existing.id });
        return {
          run: existing,
          accountLease: leases[0] ?? {
            id: "existing",
            accountId: existing.accountId,
            runId: existing.id,
            reservedAt: existing.startedAt ?? this.now().toISOString(),
            expiresAt: this.now().toISOString(),
            releasedAt: existing.completedAt,
            estimatedCost: existing.estimatedCost ?? null,
          },
          worktreeLease: wtLeases[0] ?? null,
          events: this.persistence.listRunEvents({ runId: existing.id }),
          budgetWarnings: [],
          requiresApproval: false,
          failoverAttempted: false,
          idempotentHit: true,
        };
      }
    }

    const conversationId = input.conversationId ?? `conv_${input.taskId}`;
    const projectId = input.projectId ?? null;
    const worktreeId = projectId ? (input.worktreeId ?? "default") : null;
    const autoFailover = input.autoFailover !== false;
    const excludeAccounts = new Set<string>(input.excludeAccountIds ?? []);

    let failoverAttempted = false;
    let lastError: unknown;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const runId = id("run");
      let selection: AccountSelectionResult;
      try {
        if (attempt === 0) {
          selection = await this.accountBroker.selectAndReserveAccount({
            runId,
            provider: input.provider,
            preferredAccountId: input.preferredAccountId,
            excludeAccountIds: Array.from(excludeAccounts),
            model: input.model,
            requiredTools: input.requiredTools,
            estimatedCostUsd: input.estimatedCostUsd,
            workspaceId: input.workspaceId,
            botId: input.botId,
            projectId: projectId ?? undefined,
          });
        } else {
          failoverAttempted = true;
          const excludedList = Array.from(excludeAccounts);
          selection = await this.accountBroker.selectFailoverCandidate({
            runId,
            failedAccountId: excludedList[excludedList.length - 1] ?? "",
            failedProvider: input.provider,
            excludeAccountIds: excludedList,
            model: input.model,
            requiredTools: input.requiredTools,
            estimatedCostUsd: input.estimatedCostUsd,
            workspaceId: input.workspaceId,
            botId: input.botId,
            projectId: projectId ?? undefined,
          });
        }
      } catch (error) {
        if (attempt === 0) throw error;
        throw lastError ?? error;
      }

      let worktreeLease: WorktreeLease | null = null;
      if (projectId && worktreeId) {
        try {
          worktreeLease = this.worktreeLeases.acquireLease({
            projectId,
            worktreeId,
            worktreePath: input.workspacePath ?? null,
            runId,
            taskId: input.taskId,
            mode: "write",
          });
        } catch (error) {
          this.accountBroker.releaseLeasesForRun(runId);
          throw error;
        }
      }

      const nowIso = this.now().toISOString();
      let run: Run = {
        id: runId,
        taskId: input.taskId,
        conversationId,
        projectId,
        provider: selection.provider,
        accountId: selection.account.id,
        model: selection.model,
        nativeSessionId: null,
        worktreeId,
        status: "queued",
        continuesRunId: null,
        startedAt: null,
        completedAt: null,
        requestId: input.requestId ?? null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.persistence.saveRun(run);

      const adapter = this.providers.require(selection.provider);
      try {
        const providerRun = await adapter.startRun({
          runId,
          taskId: input.taskId,
          conversationId,
          projectId,
          accountId: selection.account.id,
          model: selection.model,
          goal: input.goal,
          acceptanceCriteria: input.acceptanceCriteria,
          userConstraints: input.userConstraints,
          permissionMode: input.permissionMode,
          workspacePath: input.workspacePath,
          worktreeId,
          mode: input.executionMode,
          autoComplete: input.autoComplete,
          simulateFailure: attempt === 0 ? input.simulateFailure : null,
          knownSecrets: input.knownSecrets,
        });

        run = {
          ...run,
          nativeSessionId: providerRun.nativeSessionId,
          status: providerRun.status,
          startedAt: providerRun.startedAt,
          completedAt: providerRun.completedAt,
          error: providerRun.error ?? null,
          errorCode: providerRun.errorCode ?? null,
          estimatedCost: providerRun.usage?.estimatedCostUsd ?? null,
          toolCallCount: providerRun.toolCallCount ?? 0,
          changedFilesCount: providerRun.changedFilesCount ?? 0,
          updatedAt: this.now().toISOString(),
        };
        this.persistence.saveRun(run);

        const events = await this.syncAdapterEvents(run, input.knownSecrets);

        if (providerRun.usage) {
          this.accountBroker.recordUsage({
            accountId: run.accountId,
            provider: run.provider,
            model: run.model,
            runId: run.id,
            inputTokens: providerRun.usage.inputTokens,
            outputTokens: providerRun.usage.outputTokens,
            estimatedCostUsd: providerRun.usage.estimatedCostUsd,
            workspaceId: input.workspaceId,
            botId: input.botId,
            projectId: projectId ?? undefined,
          });
        }

        if (run.status === "failed") {
          this.applyAccountFailureSignal(run.accountId, run.provider, run.errorCode ?? "unknown");
          this.accountBroker.releaseLeasesForRun(run.id);
          if (worktreeLease) this.worktreeLeases.releaseLeasesForRun(run.id);

          const failoverEligible =
            autoFailover &&
            (run.errorCode === "quota_exhausted" ||
              run.errorCode === "auth_expired" ||
              run.errorCode === "rate_limited");

          if (failoverEligible) {
            if (run.requestId) {
              run = { ...run, requestId: null, updatedAt: this.now().toISOString() };
              this.persistence.saveRun(run);
            }
            excludeAccounts.add(run.accountId);
            lastError = new Error(run.error ?? `Run failed (${run.errorCode})`);
            continue;
          }

          await this.hooks.onTaskStatusChange?.({
            taskId: input.taskId,
            status: "failed",
            runId: run.id,
            reason: run.error ?? undefined,
          });
          await this.emitAudit({
            action: "run.start",
            actor: input.actor ?? "orchestrator",
            taskId: input.taskId,
            runId: run.id,
            handoffId: null,
            projectId,
            worktreeId,
            provider: run.provider,
            accountId: run.accountId,
            model: run.model,
            status: "failed",
            detail: { error: run.error, errorCode: run.errorCode },
          });

          return {
            run,
            accountLease: selection.lease,
            worktreeLease,
            events,
            budgetWarnings: selection.budgetWarnings,
            requiresApproval: selection.requiresApproval,
            failoverAttempted,
            idempotentHit: false,
          };
        }

        if (run.status === "completed") {
          this.accountBroker.releaseLeasesForRun(run.id);
          if (worktreeLease) this.worktreeLeases.releaseLeasesForRun(run.id);
          await this.hooks.onTaskStatusChange?.({
            taskId: input.taskId,
            status: "to_verify",
            runId: run.id,
          });
        } else {
          await this.hooks.onTaskStatusChange?.({
            taskId: input.taskId,
            status: "in_progress",
            runId: run.id,
          });
        }

        await this.emitAudit({
          action: "run.start",
          actor: input.actor ?? "orchestrator",
          taskId: input.taskId,
          runId: run.id,
          handoffId: null,
          projectId,
          worktreeId,
          provider: run.provider,
          accountId: run.accountId,
          model: run.model,
          status: "ok",
          detail: { status: run.status, failoverAttempted },
        });

        return {
          run,
          accountLease: selection.lease,
          worktreeLease,
          events,
          budgetWarnings: selection.budgetWarnings,
          requiresApproval: selection.requiresApproval,
          failoverAttempted,
          idempotentHit: false,
        };
      } catch (error) {
        this.accountBroker.releaseLeasesForRun(runId);
        if (worktreeLease) this.worktreeLeases.releaseLeasesForRun(runId);

        const errMsg = error instanceof Error ? error.message : String(error);
        const errCode = ((error as { code?: RunErrorCode })?.code ??
          "start_failure") as RunErrorCode;
        const willFailover =
          autoFailover &&
          (errCode === "quota_exhausted" ||
            errCode === "auth_expired" ||
            errCode === "start_failure");
        run = {
          ...run,
          requestId: willFailover ? null : run.requestId,
          status: "failed",
          error: redactString(errMsg, this.keychain.getKnownMockSecrets()).redacted,
          errorCode: errCode,
          completedAt: this.now().toISOString(),
          updatedAt: this.now().toISOString(),
        };
        this.persistence.saveRun(run);
        await this.recordRunEvent({
          run,
          type: "run_failed",
          message: run.error ?? "Run start failed",
          payload: { errorCode: errCode },
          knownSecrets: input.knownSecrets,
        });

        if (willFailover) {
          this.applyAccountFailureSignal(run.accountId, run.provider, errCode);
          excludeAccounts.add(run.accountId);
          lastError = error;
          continue;
        }

        await this.hooks.onTaskStatusChange?.({
          taskId: input.taskId,
          status: "failed",
          runId: run.id,
          reason: run.error ?? undefined,
        });
        throw error;
      }
    }

    throw lastError ?? new Error("Failed to start run after failover attempts");
  }

  private applyAccountFailureSignal(
    accountId: string,
    provider: string,
    errorCode: RunErrorCode,
  ): void {
    if (errorCode === "auth_expired") {
      try {
        this.accountBroker.setAccountHealth(accountId, "expired");
      } catch {
        // ignore if account removed
      }
    } else if (errorCode === "quota_exhausted") {
      this.accountBroker.recordQuotaSnapshot({
        accountId,
        provider,
        window: "session",
        remaining: 0,
        confidence: "reported",
      });
      try {
        this.accountBroker.setAccountHealth(accountId, "degraded");
      } catch {
        // ignore
      }
    }
  }

  /**
   * Enforces worktree write locking before recording a write operation from a Run.
   * Throws WorktreeWriteBlockedError if another run holds the worktree or if this run is checkpointing.
   */
  async recordRunWrite(
    runId: string,
    action: string,
    detail: Record<string, unknown> = {},
  ): Promise<RunEvent> {
    const run = this.persistence.getRun(runId);
    if (!run) throw new Error(`Run "${runId}" not found`);
    if (run.projectId && run.worktreeId) {
      this.worktreeLeases.assertCanWrite(run.projectId, run.worktreeId, run.id);
    }
    return this.recordRunEvent({
      run,
      type: "tool_call",
      message: `Write action: ${action}`,
      payload: { action, ...detail },
    });
  }

  async pauseRun(runId: string, actor = "user"): Promise<Run> {
    const run = this.persistence.getRun(runId);
    if (!run) throw new Error(`Run "${runId}" not found`);
    const adapter = this.providers.get(run.provider);
    if (adapter) {
      await adapter.pauseRun(run.id);
    }
    const updated: Run = {
      ...run,
      status: "paused",
      updatedAt: this.now().toISOString(),
    };
    this.persistence.saveRun(updated);
    await this.recordRunEvent({
      run: updated,
      type: "run_paused",
      message: `Run ${run.id} paused`,
    });
    await this.emitAudit({
      action: "run.pause",
      actor,
      taskId: run.taskId,
      runId: run.id,
      handoffId: null,
      projectId: run.projectId ?? null,
      worktreeId: run.worktreeId,
      provider: run.provider,
      accountId: run.accountId,
      model: run.model,
      status: "ok",
      detail: {},
    });
    return updated;
  }

  async resumeRun(runId: string, prompt?: string, actor = "user"): Promise<Run> {
    const run = this.persistence.getRun(runId);
    if (!run) throw new Error(`Run "${runId}" not found`);
    if (run.status !== "paused") {
      throw new Error(`Cannot resume run "${runId}" in status "${run.status}"`);
    }

    this.accountBroker.reserveLease({
      accountId: run.accountId,
      runId: run.id,
      estimatedCost: run.estimatedCost ?? null,
    });
    if (run.projectId && run.worktreeId) {
      this.worktreeLeases.acquireLease({
        projectId: run.projectId,
        worktreeId: run.worktreeId,
        runId: run.id,
        taskId: run.taskId,
        mode: "write",
      });
    }

    const adapter = this.providers.require(run.provider);
    const resumed = await adapter.resumeRun({
      runId: run.id,
      taskId: run.taskId,
      conversationId: run.conversationId,
      projectId: run.projectId,
      accountId: run.accountId,
      model: run.model,
      nativeSessionId: run.nativeSessionId ?? `${run.provider}_sess_${run.id}`,
      prompt,
      worktreeId: run.worktreeId,
    });

    const updated: Run = {
      ...run,
      nativeSessionId: resumed.nativeSessionId,
      status: resumed.status,
      updatedAt: this.now().toISOString(),
    };
    this.persistence.saveRun(updated);
    await this.recordRunEvent({
      run: updated,
      type: "run_resumed",
      message: prompt ? `Run ${run.id} resumed with prompt` : `Run ${run.id} resumed`,
      payload: { prompt: prompt ?? null },
    });
    await this.hooks.onTaskStatusChange?.({
      taskId: run.taskId,
      status: "in_progress",
      runId: run.id,
    });
    await this.emitAudit({
      action: "run.resume",
      actor,
      taskId: run.taskId,
      runId: run.id,
      handoffId: null,
      projectId: run.projectId ?? null,
      worktreeId: run.worktreeId,
      provider: run.provider,
      accountId: run.accountId,
      model: run.model,
      status: "ok",
      detail: {},
    });
    return updated;
  }

  async completeRun(runId: string, summary?: string, actor = "orchestrator"): Promise<Run> {
    const run = this.persistence.getRun(runId);
    if (!run) throw new Error(`Run "${runId}" not found`);
    if (run.projectId && run.worktreeId) {
      this.worktreeLeases.assertCanWrite(run.projectId, run.worktreeId, run.id);
    }

    const adapter = this.providers.get(run.provider) as ControllableProviderAdapter | undefined;
    if (adapter?.completeRun) {
      try {
        await adapter.completeRun(run.id, summary);
      } catch {
        // tolerate if adapter state was not kept in memory
      }
    }

    const completedAt = this.now().toISOString();
    const updated: Run = {
      ...run,
      status: "completed",
      completedAt,
      updatedAt: completedAt,
    };
    this.persistence.saveRun(updated);

    await this.recordRunEvent({
      run: updated,
      type: "run_completed",
      message: summary ?? `Run ${run.id} completed`,
    });

    this.accountBroker.releaseLeasesForRun(run.id);
    this.worktreeLeases.releaseLeasesForRun(run.id);

    await this.hooks.onTaskStatusChange?.({
      taskId: run.taskId,
      status: "to_verify",
      runId: run.id,
    });
    await this.emitAudit({
      action: "run.complete",
      actor,
      taskId: run.taskId,
      runId: run.id,
      handoffId: null,
      projectId: run.projectId ?? null,
      worktreeId: run.worktreeId,
      provider: run.provider,
      accountId: run.accountId,
      model: run.model,
      status: "ok",
      detail: { summary: summary ?? null },
    });
    return updated;
  }

  async cancelRun(runId: string, reason = "Cancelled by user", actor = "user"): Promise<Run> {
    const run = this.persistence.getRun(runId);
    if (!run) throw new Error(`Run "${runId}" not found`);

    const adapter = this.providers.get(run.provider);
    if (adapter) {
      try {
        await adapter.cancelRun(run.id);
      } catch {
        // ignore if already stopped
      }
    }

    const completedAt = this.now().toISOString();
    const updated: Run = {
      ...run,
      status: "cancelled",
      error: reason,
      errorCode: "cancelled",
      completedAt,
      updatedAt: completedAt,
    };
    this.persistence.saveRun(updated);

    await this.recordRunEvent({
      run: updated,
      type: "run_cancelled",
      message: reason,
    });

    this.accountBroker.releaseLeasesForRun(run.id);
    this.worktreeLeases.releaseLeasesForRun(run.id);

    await this.hooks.onTaskStatusChange?.({
      taskId: run.taskId,
      status: "cancelled",
      runId: run.id,
      reason,
    });
    await this.emitAudit({
      action: "run.cancel",
      actor,
      taskId: run.taskId,
      runId: run.id,
      handoffId: null,
      projectId: run.projectId ?? null,
      worktreeId: run.worktreeId,
      provider: run.provider,
      accountId: run.accountId,
      model: run.model,
      status: "ok",
      detail: { reason },
    });
    return updated;
  }

  async handoffRun(request: HandoffRequest, actor = "user"): Promise<HandoffResult> {
    const result = await this.handoffService.handoff(request);
    await this.emitAudit({
      action: "run.handoff",
      actor,
      taskId: result.handoff.taskId,
      runId: result.targetRun?.id ?? result.sourceRun.id,
      handoffId: result.handoff.id,
      projectId: result.handoff.context.projectId,
      worktreeId: result.handoff.context.worktreeId,
      provider: result.handoff.targetProvider,
      accountId: result.handoff.targetAccountId,
      model: result.handoff.targetModel,
      status: result.handoff.status === "completed" ? "ok" : "failed",
      detail: {
        sourceRunId: result.sourceRun.id,
        targetRunId: result.targetRun?.id ?? null,
        mode: result.handoff.mode,
        trigger: result.handoff.trigger,
        idempotentHit: result.idempotentHit,
      },
    });
    return result;
  }

  /**
   * Handles a mid-run failure (e.g. quota exhaustion or auth expiration) by updating account state
   * and optionally performing an automatic handoff to a healthy failover account/provider.
   */
  async handleRunFailure(
    runId: string,
    errorCode: RunErrorCode,
    errorMessage: string,
    options: {
      autoFailover?: boolean | undefined;
      handoffRequestId?: string | undefined;
      workspacePath?: string | null | undefined;
    } = {},
  ): Promise<{ recovered: boolean; handoff?: HandoffResult | undefined; run: Run }> {
    const run = this.persistence.getRun(runId);
    if (!run) throw new Error(`Run "${runId}" not found`);

    this.applyAccountFailureSignal(run.accountId, run.provider, errorCode);

    const safeError = redactString(errorMessage, this.keychain.getKnownMockSecrets()).redacted;
    const failedRun: Run = {
      ...run,
      status: "failed",
      error: safeError,
      errorCode,
      updatedAt: this.now().toISOString(),
    };
    this.persistence.saveRun(failedRun);

    await this.recordRunEvent({
      run: failedRun,
      type: "run_failed",
      message: safeError,
      payload: { errorCode },
    });

    const shouldFailover =
      options.autoFailover !== false &&
      (errorCode === "quota_exhausted" ||
        errorCode === "auth_expired" ||
        errorCode === "rate_limited" ||
        errorCode === "tool_missing");

    if (shouldFailover) {
      const trigger =
        errorCode === "quota_exhausted"
          ? "quota_exhausted"
          : errorCode === "auth_expired"
            ? "auth_expired"
            : errorCode === "tool_missing"
              ? "missing_tool"
              : "run_failed";
      try {
        const handoff = await this.handoffRun(
          {
            handoffRequestId: options.handoffRequestId ?? id("hreq_failover"),
            sourceRunId: failedRun.id,
            trigger,
            workspacePath: options.workspacePath,
          },
          "auto_failover",
        );
        return { recovered: true, handoff, run: handoff.targetRun ?? failedRun };
      } catch {
        // Fall through to mark needs_user and release leases
      }
    }

    this.accountBroker.releaseLeasesForRun(failedRun.id);
    this.worktreeLeases.releaseLeasesForRun(failedRun.id);
    await this.hooks.onTaskStatusChange?.({
      taskId: failedRun.taskId,
      status: "needs_user",
      runId: failedRun.id,
      reason: safeError,
    });
    return { recovered: false, run: failedRun };
  }

  async *streamRunEvents(runId: string): AsyncIterable<RunEvent> {
    const run = this.persistence.getRun(runId);
    if (!run) throw new Error(`Run "${runId}" not found`);

    const adapter = this.providers.get(run.provider);
    if (!adapter) {
      for (const evt of this.persistence.listRunEvents({ runId })) {
        yield evt;
      }
      return;
    }

    const seenAdapterIds = new Set<string>(
      this.persistence
        .listRunEvents({ runId })
        .map((e) => (typeof e.payload.adapterEventId === "string" ? e.payload.adapterEventId : ""))
        .filter(Boolean),
    );

    for await (const rawEvent of adapter.streamEvents(runId)) {
      if (seenAdapterIds.has(rawEvent.id)) {
        const stored = this.persistence
          .listRunEvents({ runId })
          .find((e) => e.payload.adapterEventId === rawEvent.id);
        if (stored) yield stored;
        continue;
      }
      seenAdapterIds.add(rawEvent.id);
      const saved = await this.recordRunEvent({
        run,
        type: rawEvent.type,
        message: rawEvent.message ?? rawEvent.type,
        payload: { ...rawEvent.payload, adapterEventId: rawEvent.id },
      });
      yield saved;
    }
  }

  getRun(runId: string): Run | null {
    return this.persistence.getRun(runId);
  }

  listRuns(filter?: {
    taskId?: string | undefined;
    conversationId?: string | undefined;
    status?: RunStatus | undefined;
    accountId?: string | undefined;
  }): Run[] {
    return this.persistence.listRuns(filter);
  }

  listRunsForTasks(
    taskIds: ReadonlyArray<string>,
  ): Array<Pick<Run, "id" | "taskId" | "status" | "startedAt" | "updatedAt" | "completedAt">> {
    if (typeof this.persistence.listRunsForTasks === "function") {
      return this.persistence.listRunsForTasks(taskIds);
    }
    if (taskIds.length === 0) return [];
    const allowed = new Set(taskIds);
    return this.persistence.listRuns().filter((r) => allowed.has(r.taskId));
  }

  listTaskTimeline(taskId: string): RunEvent[] {
    return this.persistence.listRunEvents({ taskId });
  }

  listConversationTimeline(conversationId: string): RunEvent[] {
    return this.persistence.listRunEvents({ conversationId });
  }

  listTaskHandoffs(taskId: string): HandoffRecord[] {
    return this.persistence.listHandoffs({ taskId });
  }

  getArtifact(artifactId: string): ExecutionArtifact | null {
    return this.persistence.getArtifact(artifactId);
  }

  async listProviders(): Promise<
    Array<{ capabilities: ProviderCapabilities; health: ProviderHealth }>
  > {
    return this.providers.listProvidersWithHealth();
  }
}
