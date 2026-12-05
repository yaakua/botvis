// @effect-diagnostics globalDate:off extendsNativeError:off
import { id } from "./id.ts";
import { KeychainService, redactSecrets, redactString } from "./keychain.ts";
import type { AccountBroker } from "./account-broker.ts";
import type { ProviderRegistry } from "./providers/adapter.ts";
import { captureGitDiff, type WorktreeLeaseManager } from "./worktree-lease.ts";
import {
  MemoryExecutionPersistence,
  type AccountLease,
  type ExecutionArtifact,
  type ExecutionPersistence,
  type HandoffContext,
  type HandoffMode,
  type HandoffRecord,
  type HandoffTrigger,
  type ProviderExecutionMode,
  type ProviderRun,
  type Run,
  type RunErrorCode,
  type RunEvent,
  type RunEventType,
  type WorktreeLease,
} from "./types.ts";

export const HANDOFF_CONTEXT_SCHEMA_VERSION = 1;

export class HandoffFailedError extends Error {
  readonly code = "HANDOFF_FAILED";
  readonly handoff: HandoffRecord;
  readonly sourceRun: Run;
  readonly targetRun: Run | null;
  readonly rolledBack = true;

  constructor(
    message: string,
    params: { handoff: HandoffRecord; sourceRun: Run; targetRun: Run | null },
  ) {
    super(message);
    this.name = "HandoffFailedError";
    this.handoff = params.handoff;
    this.sourceRun = params.sourceRun;
    this.targetRun = params.targetRun;
  }
}

export interface HandoffServiceOptions {
  persistence?: ExecutionPersistence | undefined;
  accountBroker: AccountBroker;
  worktreeLeaseManager: WorktreeLeaseManager;
  providerRegistry: ProviderRegistry;
  keychain?: KeychainService | undefined;
  onRunEvent?: ((event: RunEvent) => void | Promise<void>) | undefined;
  onHandoffStateChange?: ((record: HandoffRecord) => void | Promise<void>) | undefined;
  onTaskFlaggedNeedsUser?:
    | ((params: {
        taskId: string;
        runId: string;
        handoffId: string;
        reason: string;
      }) => void | Promise<void>)
    | undefined;
  now?: (() => Date) | undefined;
}

export interface HandoffRequest {
  handoffRequestId?: string | undefined;
  sourceRunId: string;
  targetProvider?: string | undefined;
  targetAccountId?: string | undefined;
  targetModel?: string | undefined;
  excludeAccountIds?: string[] | undefined;
  trigger?: HandoffTrigger | undefined;
  goal?: string | undefined;
  acceptanceCriteria?: string[] | undefined;
  userConstraints?: string[] | undefined;
  decisions?: string[] | undefined;
  openQuestions?: string[] | undefined;
  nextActions?: string[] | undefined;
  permissionMode?: string | undefined;
  riskFlags?: string[] | undefined;
  workspacePath?: string | null | undefined;
  workspaceId?: string | undefined;
  botId?: string | undefined;
  requiredTools?: string[] | undefined;
  estimatedCostUsd?: number | undefined;
  knownSecrets?: string[] | undefined;
  executionMode?: ProviderExecutionMode | undefined;
  autoCompleteTarget?: boolean | undefined;
  targetSimulateFailure?: RunErrorCode | null | undefined;
}

export interface HandoffResult {
  handoff: HandoffRecord;
  sourceRun: Run;
  targetRun: Run | null;
  targetAccountLease?: AccountLease | undefined;
  worktreeLease?: WorktreeLease | undefined;
  idempotentHit: boolean;
}

/**
 * Encodes a HandoffContext to JSON after redacting any secrets and merging redacted labels into `excludedSecrets`.
 */
export function encodeHandoffContext(
  context: HandoffContext,
  knownSecrets: readonly string[] = [],
): string {
  const { redacted, excludedSecrets } = redactSecrets(context, knownSecrets);
  const merged: HandoffContext = {
    ...redacted,
    schemaVersion: redacted.schemaVersion || HANDOFF_CONTEXT_SCHEMA_VERSION,
    excludedSecrets: Array.from(
      new Set([...(redacted.excludedSecrets ?? []), ...excludedSecrets]),
    ).sort(),
  };
  return JSON.stringify(merged);
}

/**
 * Decodes and validates a serialized HandoffContext, always ensuring secret redaction.
 */
export function decodeHandoffContext(
  encoded: string,
  knownSecrets: readonly string[] = [],
): HandoffContext {
  const parsed = JSON.parse(encoded) as Partial<HandoffContext>;
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid HandoffContext payload: expected JSON object");
  }
  const requiredStrings: Array<keyof HandoffContext> = [
    "conversationId",
    "taskId",
    "sourceRunId",
    "goal",
    "projectId",
  ];
  for (const field of requiredStrings) {
    if (typeof parsed[field] !== "string") {
      throw new Error(`Invalid HandoffContext: missing required string field "${field}"`);
    }
  }

  const normalized: HandoffContext = {
    schemaVersion:
      typeof parsed.schemaVersion === "number"
        ? parsed.schemaVersion
        : HANDOFF_CONTEXT_SCHEMA_VERSION,
    conversationId: parsed.conversationId as string,
    taskId: parsed.taskId as string,
    sourceRunId: parsed.sourceRunId as string,
    goal: parsed.goal as string,
    acceptanceCriteria: Array.isArray(parsed.acceptanceCriteria)
      ? parsed.acceptanceCriteria.map(String)
      : [],
    userConstraints: Array.isArray(parsed.userConstraints)
      ? parsed.userConstraints.map(String)
      : [],
    decisions: Array.isArray(parsed.decisions) ? parsed.decisions.map(String) : [],
    projectId: parsed.projectId as string,
    worktreeId: parsed.worktreeId ?? null,
    baseCommit: parsed.baseCommit ?? null,
    diffArtifactId: parsed.diffArtifactId ?? null,
    testArtifactId: parsed.testArtifactId ?? null,
    recentSummary: typeof parsed.recentSummary === "string" ? parsed.recentSummary : "",
    openQuestions: Array.isArray(parsed.openQuestions) ? parsed.openQuestions.map(String) : [],
    nextActions: Array.isArray(parsed.nextActions) ? parsed.nextActions.map(String) : [],
    permissionMode:
      typeof parsed.permissionMode === "string" ? parsed.permissionMode : "workspace_write",
    riskFlags: Array.isArray(parsed.riskFlags) ? parsed.riskFlags.map(String) : [],
    excludedSecrets: Array.isArray(parsed.excludedSecrets)
      ? parsed.excludedSecrets.map(String)
      : [],
  };

  const { redacted, excludedSecrets } = redactSecrets(normalized, knownSecrets);
  redacted.excludedSecrets = Array.from(
    new Set([...redacted.excludedSecrets, ...excludedSecrets]),
  ).sort();
  return redacted;
}

/**
 * Runs the checkpoint-and-handoff state machine with worktree write-blocking,
 * native resume vs cross-provider context injection, idempotency, and rollback.
 */
export class HandoffService {
  private readonly persistence: ExecutionPersistence;
  private readonly accountBroker: AccountBroker;
  private readonly worktreeLeaseManager: WorktreeLeaseManager;
  private readonly providerRegistry: ProviderRegistry;
  private readonly keychain: KeychainService | undefined;
  private readonly onRunEvent: ((event: RunEvent) => void | Promise<void>) | undefined;
  private readonly onHandoffStateChange:
    | ((record: HandoffRecord) => void | Promise<void>)
    | undefined;
  private readonly onTaskFlaggedNeedsUser: HandoffServiceOptions["onTaskFlaggedNeedsUser"];
  private readonly now: () => Date;

  constructor(options: HandoffServiceOptions) {
    this.persistence = options.persistence ?? new MemoryExecutionPersistence();
    this.accountBroker = options.accountBroker;
    this.worktreeLeaseManager = options.worktreeLeaseManager;
    this.providerRegistry = options.providerRegistry;
    this.keychain = options.keychain;
    this.onRunEvent = options.onRunEvent;
    this.onHandoffStateChange = options.onHandoffStateChange;
    this.onTaskFlaggedNeedsUser = options.onTaskFlaggedNeedsUser;
    this.now = options.now ?? (() => new Date());
  }

  private async emitRunEvent(params: {
    runId: string;
    taskId: string;
    conversationId: string | null;
    handoffId?: string | null | undefined;
    type: RunEventType;
    provider: string;
    accountId: string;
    message: string;
    payload?: Record<string, unknown> | undefined;
    knownSecrets?: readonly string[] | undefined;
  }): Promise<RunEvent> {
    const secrets = params.knownSecrets ?? [];
    const safeMsg = redactString(params.message, secrets);
    const safePayload = redactSecrets(params.payload ?? {}, secrets);
    const seq = this.persistence.nextEventSequence(params.taskId, params.conversationId);
    const event: RunEvent = {
      id: id("revt"),
      runId: params.runId,
      taskId: params.taskId,
      conversationId: params.conversationId,
      handoffId: params.handoffId ?? null,
      sequence: seq,
      type: params.type,
      provider: params.provider,
      accountId: params.accountId,
      message: safeMsg.redacted,
      payload: safePayload.redacted,
      occurredAt: this.now().toISOString(),
    };
    this.persistence.saveRunEvent(event);
    await this.onRunEvent?.(event);
    return event;
  }

  private async collectKnownSecrets(
    request: HandoffRequest,
    sourceAccountId: string,
  ): Promise<string[]> {
    const secrets = new Set<string>(request.knownSecrets ?? []);
    if (this.keychain) {
      for (const s of this.keychain.getKnownMockSecrets()) {
        if (s.length >= 4) secrets.add(s);
      }
      const sourceSecret = await this.accountBroker.resolveCredential(sourceAccountId);
      if (sourceSecret && sourceSecret.length >= 4) {
        secrets.add(sourceSecret);
      }
    }
    return Array.from(secrets);
  }

  async handoff(request: HandoffRequest): Promise<HandoffResult> {
    const handoffRequestId = request.handoffRequestId ?? id("hreq");

    const existing = this.persistence.getHandoffByRequestId(handoffRequestId);
    if (existing) {
      const sourceRun = this.persistence.getRun(existing.sourceRunId);
      const targetRun = existing.targetRunId ? this.persistence.getRun(existing.targetRunId) : null;
      return {
        handoff: existing,
        sourceRun:
          sourceRun ??
          ({
            id: existing.sourceRunId,
            taskId: existing.taskId,
            conversationId: existing.conversationId,
            provider: existing.sourceProvider,
            accountId: existing.sourceAccountId,
            model: "",
            nativeSessionId: null,
            worktreeId: existing.context.worktreeId,
            status: "handoff",
            continuesRunId: null,
            startedAt: null,
            completedAt: existing.completedAt,
          } as Run),
        targetRun,
        idempotentHit: true,
      };
    }

    const sourceRun = this.persistence.getRun(request.sourceRunId);
    if (!sourceRun) {
      throw new Error(`Source run "${request.sourceRunId}" not found`);
    }
    if (sourceRun.status === "completed" || sourceRun.status === "cancelled") {
      throw new Error(
        `Cannot handoff source run "${sourceRun.id}" because it is already ${sourceRun.status}`,
      );
    }

    const previousSourceStatus = sourceRun.status;
    const conversationId = sourceRun.conversationId ?? `conv_${sourceRun.taskId}`;
    const projectId = sourceRun.projectId ?? "default";
    const worktreeId = sourceRun.worktreeId ?? "default";
    const trigger: HandoffTrigger = request.trigger ?? "manual";
    const handoffId = id("hoff");
    const knownSecrets = await this.collectKnownSecrets(request, sourceRun.accountId);

    let sourceWorktreeLease = this.worktreeLeaseManager.getActiveLease(projectId, worktreeId);
    if (!sourceWorktreeLease) {
      sourceWorktreeLease = this.worktreeLeaseManager.acquireLease({
        projectId,
        worktreeId,
        worktreePath: request.workspacePath ?? null,
        runId: sourceRun.id,
        taskId: sourceRun.taskId,
        mode: "write",
      });
    } else if (sourceWorktreeLease.runId !== sourceRun.id) {
      throw new Error(
        `Worktree (${projectId}, ${worktreeId}) is currently locked by run ${sourceWorktreeLease.runId}, not ${sourceRun.id}`,
      );
    }

    // running(A) -> checkpointing & immediately block writes from A
    const checkpointingRun: Run = {
      ...sourceRun,
      status: "checkpointing",
      updatedAt: this.now().toISOString(),
    };
    this.persistence.saveRun(checkpointingRun);
    this.worktreeLeaseManager.blockWrites(projectId, worktreeId, sourceRun.id);

    await this.emitRunEvent({
      runId: sourceRun.id,
      taskId: sourceRun.taskId,
      conversationId,
      handoffId,
      type: "checkpoint_started",
      provider: sourceRun.provider,
      accountId: sourceRun.accountId,
      message: `Run ${sourceRun.id} entered checkpointing (writes blocked on ${projectId}/${worktreeId})`,
      payload: { projectId, worktreeId, trigger },
      knownSecrets,
    });

    const sourceAdapter = this.providerRegistry.get(sourceRun.provider);
    if (sourceAdapter) {
      try {
        await sourceAdapter.pauseRun(sourceRun.id);
      } catch {
        // Tolerate already paused/failed source run
      }
    }

    const snapshot = sourceAdapter
      ? await sourceAdapter.snapshotContext(sourceRun.id)
      : {
          runId: sourceRun.id,
          provider: sourceRun.provider,
          nativeSessionId: sourceRun.nativeSessionId,
          goal: request.goal ?? "",
          acceptanceCriteria: [],
          userConstraints: [],
          decisions: [],
          baseCommit: null,
          diffContent: null,
          testOutput: null,
          changedFiles: [],
          recentSummary: "",
          openQuestions: [],
          nextActions: [],
          permissionMode: request.permissionMode ?? "workspace_write",
          riskFlags: [],
          excludedSecrets: [],
          capturedAt: this.now().toISOString(),
        };

    const effectiveWorkspacePath = request.workspacePath ?? sourceWorktreeLease.worktreePath;
    const gitSnapshot = effectiveWorkspacePath
      ? await captureGitDiff(effectiveWorkspacePath)
      : null;

    let diffArtifactId: string | null = null;
    const rawDiff = snapshot.diffContent ?? (gitSnapshot?.diff || null);
    const changedFiles =
      snapshot.changedFiles.length > 0 ? snapshot.changedFiles : (gitSnapshot?.changedFiles ?? []);

    const collectedExcludedSecrets = new Set<string>(snapshot.excludedSecrets);

    if (rawDiff || changedFiles.length > 0) {
      const redactedDiff = redactString(
        rawDiff || `Changed files:\n${changedFiles.join("\n")}`,
        knownSecrets,
      );
      for (const s of redactedDiff.excludedSecrets) collectedExcludedSecrets.add(s);

      const diffArtifact: ExecutionArtifact = {
        id: id("art_diff"),
        taskId: sourceRun.taskId,
        runId: sourceRun.id,
        kind: "diff",
        summary: gitSnapshot?.summary ?? `Diff snapshot (${changedFiles.length} changed file(s))`,
        content: redactedDiff.redacted,
        createdAt: this.now().toISOString(),
      };
      this.persistence.saveArtifact(diffArtifact);
      diffArtifactId = diffArtifact.id;
    }

    let testArtifactId: string | null = null;
    if (snapshot.testOutput) {
      const redactedTest = redactString(snapshot.testOutput, knownSecrets);
      for (const s of redactedTest.excludedSecrets) collectedExcludedSecrets.add(s);

      const testArtifact: ExecutionArtifact = {
        id: id("art_test"),
        taskId: sourceRun.taskId,
        runId: sourceRun.id,
        kind: "test",
        summary: redactedTest.redacted.slice(0, 200),
        content: redactedTest.redacted,
        createdAt: this.now().toISOString(),
      };
      this.persistence.saveArtifact(testArtifact);
      testArtifactId = testArtifact.id;
    }

    const rawContext: HandoffContext = {
      schemaVersion: HANDOFF_CONTEXT_SCHEMA_VERSION,
      conversationId,
      taskId: sourceRun.taskId,
      sourceRunId: sourceRun.id,
      goal: request.goal ?? (snapshot.goal || `Continue task ${sourceRun.taskId}`),
      acceptanceCriteria: Array.from(
        new Set([...(snapshot.acceptanceCriteria ?? []), ...(request.acceptanceCriteria ?? [])]),
      ),
      userConstraints: Array.from(
        new Set([...(snapshot.userConstraints ?? []), ...(request.userConstraints ?? [])]),
      ),
      decisions: Array.from(new Set([...(snapshot.decisions ?? []), ...(request.decisions ?? [])])),
      projectId,
      worktreeId,
      baseCommit: snapshot.baseCommit ?? gitSnapshot?.baseCommit ?? null,
      diffArtifactId,
      testArtifactId,
      recentSummary:
        snapshot.recentSummary ||
        `Checkpointed ${sourceRun.provider} run ${sourceRun.id} for handoff`,
      openQuestions: Array.from(
        new Set([...(snapshot.openQuestions ?? []), ...(request.openQuestions ?? [])]),
      ),
      nextActions: Array.from(
        new Set([...(snapshot.nextActions ?? []), ...(request.nextActions ?? [])]),
      ),
      permissionMode: request.permissionMode ?? snapshot.permissionMode ?? "workspace_write",
      riskFlags: Array.from(new Set([...(snapshot.riskFlags ?? []), ...(request.riskFlags ?? [])])),
      excludedSecrets: Array.from(collectedExcludedSecrets).sort(),
    };

    const { redacted: sanitizedContext, excludedSecrets: contextRedactions } = redactSecrets(
      rawContext,
      knownSecrets,
    );
    sanitizedContext.excludedSecrets = Array.from(
      new Set([...sanitizedContext.excludedSecrets, ...contextRedactions]),
    ).sort();

    await this.emitRunEvent({
      runId: sourceRun.id,
      taskId: sourceRun.taskId,
      conversationId,
      handoffId,
      type: "checkpoint_completed",
      provider: sourceRun.provider,
      accountId: sourceRun.accountId,
      message: `Checkpoint captured (diffArtifactId=${diffArtifactId ?? "none"}, testArtifactId=${testArtifactId ?? "none"})`,
      payload: {
        baseCommit: sanitizedContext.baseCommit,
        diffArtifactId,
        testArtifactId,
        excludedSecrets: sanitizedContext.excludedSecrets,
      },
      knownSecrets,
    });

    const desiredProvider = request.targetProvider?.toLowerCase() ?? sourceRun.provider;
    let mode: HandoffMode = "cross_provider_bundle";
    if (desiredProvider === sourceRun.provider && sourceRun.nativeSessionId) {
      const targetAdapter = this.providerRegistry.get(desiredProvider);
      if (targetAdapter) {
        const caps = await targetAdapter.capabilities();
        if (caps.supportsNativeResume) {
          mode = "native_resume";
        }
      }
    }

    let handoffRecord: HandoffRecord = {
      id: handoffId,
      handoffRequestId,
      taskId: sourceRun.taskId,
      conversationId,
      sourceRunId: sourceRun.id,
      targetRunId: null,
      sourceProvider: sourceRun.provider,
      targetProvider: desiredProvider,
      sourceAccountId: sourceRun.accountId,
      targetAccountId: null,
      targetModel: request.targetModel ?? null,
      mode,
      trigger,
      status: "handoff_pending",
      context: sanitizedContext,
      error: null,
      createdAt: this.now().toISOString(),
      completedAt: null,
    };
    this.persistence.saveHandoff(handoffRecord);
    await this.onHandoffStateChange?.(handoffRecord);

    await this.emitRunEvent({
      runId: sourceRun.id,
      taskId: sourceRun.taskId,
      conversationId,
      handoffId,
      type: "handoff_requested",
      provider: sourceRun.provider,
      accountId: sourceRun.accountId,
      message: `Handoff requested from ${sourceRun.provider} to ${desiredProvider} (${mode}, trigger=${trigger})`,
      payload: {
        handoffId,
        handoffRequestId,
        sourceProvider: sourceRun.provider,
        targetProvider: desiredProvider,
        mode,
        trigger,
      },
      knownSecrets,
    });

    const rollback = async (
      reason: string,
      targetRunIdToClean: string | null,
      worktreeTransferred: boolean,
      targetRunRecord: Run | null,
    ): Promise<never> => {
      const safeReason = redactString(reason, knownSecrets).redacted;

      if (targetRunIdToClean) {
        this.accountBroker.releaseLeasesForRun(targetRunIdToClean);
        if (worktreeTransferred) {
          this.worktreeLeaseManager.releaseLeasesForRun(targetRunIdToClean);
        }
      }

      if (worktreeTransferred) {
        this.worktreeLeaseManager.restoreLease({
          projectId,
          worktreeId,
          worktreePath: effectiveWorkspacePath,
          runId: sourceRun.id,
          taskId: sourceRun.taskId,
        });
      } else {
        this.worktreeLeaseManager.unblockWrites(projectId, worktreeId, sourceRun.id);
      }

      let finalTargetRecord = targetRunRecord;
      if (finalTargetRecord) {
        const failedTarget: Run = {
          ...finalTargetRecord,
          status: "failed",
          error: safeReason,
          completedAt: this.now().toISOString(),
          updatedAt: this.now().toISOString(),
        };
        this.persistence.saveRun(failedTarget);
        finalTargetRecord = failedTarget;
      }

      const restoredSource: Run = {
        ...sourceRun,
        status: previousSourceStatus,
        updatedAt: this.now().toISOString(),
      };
      this.persistence.saveRun(restoredSource);

      handoffRecord = {
        ...handoffRecord,
        status: "failed",
        error: safeReason,
        completedAt: this.now().toISOString(),
      };
      this.persistence.saveHandoff(handoffRecord);
      await this.onHandoffStateChange?.(handoffRecord);

      await this.emitRunEvent({
        runId: sourceRun.id,
        taskId: sourceRun.taskId,
        conversationId,
        handoffId,
        type: "handoff_failed",
        provider: sourceRun.provider,
        accountId: sourceRun.accountId,
        message: `Handoff failed and rolled back to run ${sourceRun.id} (${previousSourceStatus}): ${safeReason}`,
        payload: {
          handoffId,
          restoredSourceRunId: sourceRun.id,
          restoredStatus: previousSourceStatus,
          failedTargetRunId: targetRunIdToClean,
          error: safeReason,
        },
        knownSecrets,
      });

      await this.onTaskFlaggedNeedsUser?.({
        taskId: sourceRun.taskId,
        runId: sourceRun.id,
        handoffId,
        reason: safeReason,
      });

      throw new HandoffFailedError(safeReason, {
        handoff: handoffRecord,
        sourceRun: restoredSource,
        targetRun: finalTargetRecord,
      });
    };

    // Reserve target account via AccountBroker
    const targetRunId = id("run");
    handoffRecord = { ...handoffRecord, status: "reserving_account" };
    this.persistence.saveHandoff(handoffRecord);

    const excludeAccountIds = new Set<string>(request.excludeAccountIds ?? []);
    if (
      !request.targetAccountId &&
      (trigger === "quota_exhausted" || trigger === "auth_expired" || trigger === "run_failed")
    ) {
      excludeAccountIds.add(sourceRun.accountId);
    }

    let selected: Awaited<ReturnType<AccountBroker["selectAndReserveAccount"]>>;
    try {
      if (
        !request.targetProvider &&
        (trigger === "quota_exhausted" || trigger === "auth_expired")
      ) {
        selected = await this.accountBroker.selectFailoverCandidate({
          runId: targetRunId,
          failedAccountId: sourceRun.accountId,
          failedProvider: sourceRun.provider,
          excludeAccountIds: Array.from(excludeAccountIds),
          model: request.targetModel,
          requiredTools: request.requiredTools,
          estimatedCostUsd: request.estimatedCostUsd,
          workspaceId: request.workspaceId,
          botId: request.botId,
          projectId,
        });
      } else {
        selected = await this.accountBroker.selectAndReserveAccount({
          runId: targetRunId,
          provider: request.targetProvider,
          preferredAccountId: request.targetAccountId,
          excludeAccountIds: Array.from(excludeAccountIds),
          model: request.targetModel,
          requiredTools: request.requiredTools,
          estimatedCostUsd: request.estimatedCostUsd,
          workspaceId: request.workspaceId,
          botId: request.botId,
          projectId,
        });
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return rollback(`Failed to reserve target account: ${msg}`, null, false, null);
    }

    const resolvedTargetProvider = selected.provider;
    const targetAdapter = this.providerRegistry.get(resolvedTargetProvider);
    if (!targetAdapter) {
      return rollback(
        `Target provider adapter "${resolvedTargetProvider}" is not registered`,
        targetRunId,
        false,
        null,
      );
    }

    const targetCaps = await targetAdapter.capabilities();
    mode =
      resolvedTargetProvider === sourceRun.provider &&
      targetCaps.supportsNativeResume &&
      Boolean(sourceRun.nativeSessionId)
        ? "native_resume"
        : "cross_provider_bundle";

    // Transfer WorktreeLease atomically & create Run(B)
    handoffRecord = {
      ...handoffRecord,
      targetProvider: resolvedTargetProvider,
      targetAccountId: selected.account.id,
      targetModel: selected.model,
      mode,
      status: "starting_target",
    };
    this.persistence.saveHandoff(handoffRecord);

    let transferredLease: WorktreeLease;
    try {
      const transfer = this.worktreeLeaseManager.transferLease({
        projectId,
        worktreeId,
        fromRunId: sourceRun.id,
        toRunId: targetRunId,
        toTaskId: sourceRun.taskId,
      });
      transferredLease = transfer.newLease;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return rollback(`Failed to transfer worktree lease: ${msg}`, targetRunId, false, null);
    }

    const nowIso = this.now().toISOString();
    let targetRun: Run = {
      id: targetRunId,
      taskId: sourceRun.taskId,
      conversationId,
      provider: resolvedTargetProvider,
      accountId: selected.account.id,
      model: selected.model,
      nativeSessionId: mode === "native_resume" ? sourceRun.nativeSessionId : null,
      worktreeId,
      projectId,
      status: "queued",
      continuesRunId: sourceRun.id,
      startedAt: null,
      completedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.persistence.saveRun(targetRun);

    let providerRun: ProviderRun;
    try {
      if (mode === "native_resume" && sourceRun.nativeSessionId) {
        providerRun = await targetAdapter.resumeRun({
          runId: targetRunId,
          taskId: sourceRun.taskId,
          conversationId,
          projectId,
          accountId: selected.account.id,
          model: selected.model,
          nativeSessionId: sourceRun.nativeSessionId,
          handoffContext: sanitizedContext,
          workspacePath: effectiveWorkspacePath,
          worktreeId,
          mode: request.executionMode,
          autoComplete: request.autoCompleteTarget,
          simulateFailure: request.targetSimulateFailure,
          knownSecrets,
        });
      } else {
        providerRun = await targetAdapter.startRun({
          runId: targetRunId,
          taskId: sourceRun.taskId,
          conversationId,
          projectId,
          accountId: selected.account.id,
          model: selected.model,
          goal: sanitizedContext.goal,
          acceptanceCriteria: sanitizedContext.acceptanceCriteria,
          userConstraints: sanitizedContext.userConstraints,
          permissionMode: sanitizedContext.permissionMode,
          workspacePath: effectiveWorkspacePath,
          worktreeId,
          handoffContext: sanitizedContext,
          mode: request.executionMode,
          autoComplete: request.autoCompleteTarget,
          simulateFailure: request.targetSimulateFailure,
          knownSecrets,
        });
      }

      if (providerRun.status === "failed") {
        throw new Error(
          providerRun.error ?? `Target run failed (${providerRun.errorCode ?? "unknown"})`,
        );
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return rollback(`Target run failed to start: ${msg}`, targetRunId, true, targetRun);
    }

    // Finalize handoff: release Run A's account lease, mark Run A `handoff`, Run B `running`
    this.accountBroker.releaseLeasesForRun(sourceRun.id);

    const completedAt = this.now().toISOString();
    const finalSourceRun: Run = {
      ...sourceRun,
      status: "handoff",
      completedAt,
      updatedAt: completedAt,
    };
    this.persistence.saveRun(finalSourceRun);

    targetRun = {
      ...targetRun,
      nativeSessionId: providerRun.nativeSessionId,
      status: providerRun.status,
      startedAt: providerRun.startedAt,
      completedAt: providerRun.completedAt,
      estimatedCost: providerRun.usage?.estimatedCostUsd ?? null,
      toolCallCount: providerRun.toolCallCount ?? 0,
      changedFilesCount: providerRun.changedFilesCount ?? 0,
      updatedAt: completedAt,
    };
    this.persistence.saveRun(targetRun);

    handoffRecord = {
      ...handoffRecord,
      targetRunId: targetRun.id,
      status: "completed",
      completedAt,
    };
    this.persistence.saveHandoff(handoffRecord);
    await this.onHandoffStateChange?.(handoffRecord);

    await this.emitRunEvent({
      runId: targetRun.id,
      taskId: sourceRun.taskId,
      conversationId,
      handoffId,
      type: "handoff_completed",
      provider: targetRun.provider,
      accountId: targetRun.accountId,
      message: `Handoff completed (${sourceRun.provider} -> ${targetRun.provider} via ${mode}); Run ${targetRun.id} is ${targetRun.status}`,
      payload: {
        handoffId,
        handoffRequestId,
        sourceRunId: sourceRun.id,
        targetRunId: targetRun.id,
        sourceProvider: sourceRun.provider,
        targetProvider: targetRun.provider,
        mode,
        diffArtifactId: sanitizedContext.diffArtifactId,
        testArtifactId: sanitizedContext.testArtifactId,
        excludedSecrets: sanitizedContext.excludedSecrets,
      },
      knownSecrets,
    });

    if (providerRun.usage) {
      this.accountBroker.recordUsage({
        accountId: targetRun.accountId,
        provider: targetRun.provider,
        model: targetRun.model,
        runId: targetRun.id,
        inputTokens: providerRun.usage.inputTokens,
        outputTokens: providerRun.usage.outputTokens,
        estimatedCostUsd: providerRun.usage.estimatedCostUsd,
        workspaceId: request.workspaceId,
        botId: request.botId,
        projectId,
      });
    }

    if (targetRun.status === "completed") {
      this.accountBroker.releaseLeasesForRun(targetRun.id);
      this.worktreeLeaseManager.releaseLeasesForRun(targetRun.id);
    }

    return {
      handoff: handoffRecord,
      sourceRun: finalSourceRun,
      targetRun,
      targetAccountLease: selected.lease,
      worktreeLease: transferredLease,
      idempotentHit: false,
    };
  }

  getHandoff(handoffId: string): HandoffRecord | null {
    return this.persistence.getHandoff(handoffId);
  }

  getHandoffByRequestId(handoffRequestId: string): HandoffRecord | null {
    return this.persistence.getHandoffByRequestId(handoffRequestId);
  }

  listHandoffsForTask(taskId: string): HandoffRecord[] {
    return this.persistence.listHandoffs({ taskId });
  }
}
