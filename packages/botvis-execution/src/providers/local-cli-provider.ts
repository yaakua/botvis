// @effect-diagnostics nodeBuiltinImport:off globalDate:off extendsNativeError:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeUtil from "node:util";
import { id } from "../id.ts";
import { redactSecrets, redactString } from "../keychain.ts";
import { captureGitDiff } from "../worktree-lease.ts";
import type {
  ContextSnapshot,
  HandoffContext,
  ProviderCapabilities,
  ProviderExecutionMode,
  ProviderHealth,
  ProviderRun,
  ResumeRunInput,
  RunErrorCode,
  RunEvent,
  RunEventType,
  RunStatus,
  StartRunInput,
  UsageSnapshot,
} from "../types.ts";
import { ProviderRegistry, type ControllableProviderAdapter } from "./adapter.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

export class ProviderExecutionError extends Error {
  readonly code: RunErrorCode;
  readonly provider: string;

  constructor(provider: string, code: RunErrorCode, message: string) {
    super(message);
    this.name = "ProviderExecutionError";
    this.provider = provider;
    this.code = code;
  }
}

export interface LocalCliProviderConfig {
  provider: string;
  displayName: string;
  models: string[];
  defaultModel: string;
  tools: string[];
  cliBinary: string | null;
  cliArgsBuilder?:
    | ((prompt: string, input: StartRunInput | ResumeRunInput) => string[])
    | undefined;
  supportsNativeResume?: boolean | undefined;
  defaultMode?: ProviderExecutionMode | undefined;
  costPer1kTokensUsd?: number | undefined;
  defaultSimulateFailure?: RunErrorCode | null | undefined;
  accountFailureHooks?: Record<string, RunErrorCode> | undefined;
}

interface InternalRunState {
  run: ProviderRun;
  goal: string;
  acceptanceCriteria: string[];
  userConstraints: string[];
  decisions: string[];
  openQuestions: string[];
  nextActions: string[];
  permissionMode: string;
  riskFlags: string[];
  excludedSecrets: Set<string>;
  knownSecrets: string[];
  workspacePath: string | null;
  worktreeId: string | null;
  baseCommit: string | null;
  diffContent: string | null;
  testOutput: string | null;
  changedFiles: string[];
  recentSummary: string;
  injectedHandoff: HandoffContext | null;
  events: RunEvent[];
  eventSeq: number;
  waiters: Array<() => void>;
  closed: boolean;
  childProcess?: NodeChildProcess.ChildProcessWithoutNullStreams | null | undefined;
}

interface AccountUsageState {
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  runCount: number;
  lastModel: string | null;
  observedAt: string;
}

async function detectCliBinary(
  binary: string | null,
): Promise<{ installed: boolean; path: string | null }> {
  if (!binary) return { installed: false, path: null };
  try {
    const { stdout } = await execFileAsync("/usr/bin/which", [binary], { timeout: 3_000 });
    const resolved = stdout.trim().split(/\r?\n/)[0] ?? "";
    return resolved ? { installed: true, path: resolved } : { installed: false, path: null };
  } catch {
    return { installed: false, path: null };
  }
}

function estimateTokens(text: string): number {
  return Math.max(16, Math.ceil(text.length / 4));
}

function formatHandoffPrompt(goal: string, handoffContext?: HandoffContext | null): string {
  if (!handoffContext) return goal;
  const parts = [
    `Goal: ${handoffContext.goal || goal}`,
    handoffContext.acceptanceCriteria.length > 0
      ? `Acceptance Criteria:\n- ${handoffContext.acceptanceCriteria.join("\n- ")}`
      : "",
    handoffContext.userConstraints.length > 0
      ? `User Constraints:\n- ${handoffContext.userConstraints.join("\n- ")}`
      : "",
    handoffContext.decisions.length > 0
      ? `Decisions:\n- ${handoffContext.decisions.join("\n- ")}`
      : "",
    handoffContext.recentSummary ? `Recent Summary: ${handoffContext.recentSummary}` : "",
    handoffContext.diffArtifactId ? `Diff Artifact: ${handoffContext.diffArtifactId}` : "",
    handoffContext.testArtifactId ? `Test Artifact: ${handoffContext.testArtifactId}` : "",
    handoffContext.openQuestions.length > 0
      ? `Open Questions:\n- ${handoffContext.openQuestions.join("\n- ")}`
      : "",
    handoffContext.nextActions.length > 0
      ? `Next Actions:\n- ${handoffContext.nextActions.join("\n- ")}`
      : "",
  ].filter(Boolean);
  return parts.join("\n\n");
}

/**
 * Concrete ProviderAdapter supporting both deterministic local execution (with real workspace
 * inspection, git diff capture, test artifact generation, streaming RunEvents, checkpointing,
 * native resume, cross-provider context injection, and secret redaction) and optional real CLI
 * execution (`mode: "cli"`).
 */
export class LocalCliProviderAdapter implements ControllableProviderAdapter {
  private readonly config: LocalCliProviderConfig;
  private readonly runs = new Map<string, InternalRunState>();
  private readonly sessions = new Map<string, InternalRunState>();
  private readonly accountUsage = new Map<string, AccountUsageState>();
  private readonly accountFailureHooks = new Map<string, RunErrorCode>();
  private defaultSimulateFailure: RunErrorCode | null;

  constructor(config: LocalCliProviderConfig) {
    this.config = config;
    this.defaultSimulateFailure = config.defaultSimulateFailure ?? null;
    if (config.accountFailureHooks) {
      for (const [accountId, code] of Object.entries(config.accountFailureHooks)) {
        this.accountFailureHooks.set(accountId, code);
      }
    }
  }

  /**
   * Test/diagnostic helper to inject or clear simulated failure modes on this adapter.
   */
  setSimulatedFailure(errorCode: RunErrorCode | null, accountId?: string): void {
    if (accountId) {
      if (errorCode === null) {
        this.accountFailureHooks.delete(accountId);
      } else {
        this.accountFailureHooks.set(accountId, errorCode);
      }
      return;
    }
    this.defaultSimulateFailure = errorCode;
  }

  async capabilities(): Promise<ProviderCapabilities> {
    return {
      provider: this.config.provider,
      displayName: this.config.displayName,
      models: [...this.config.models],
      defaultModel: this.config.defaultModel,
      tools: [...this.config.tools],
      supportsStreaming: true,
      supportsPause: true,
      supportsNativeResume: this.config.supportsNativeResume ?? true,
      supportsWorktree: true,
      supportsContextInjection: true,
      cliBinary: this.config.cliBinary,
      executionModes: this.config.cliBinary ? ["deterministic", "cli"] : ["deterministic"],
    };
  }

  async healthCheck(): Promise<ProviderHealth> {
    const checkedAt = new Date().toISOString();
    const detected = await detectCliBinary(this.config.cliBinary);
    const defaultMode = this.config.defaultMode ?? "deterministic";

    if (this.config.cliBinary === null) {
      return {
        provider: this.config.provider,
        status: "healthy",
        cliInstalled: true,
        cliPath: null,
        checkedAt,
        message: "Built-in local deterministic provider ready",
      };
    }

    if (detected.installed) {
      return {
        provider: this.config.provider,
        status: "healthy",
        cliInstalled: true,
        cliPath: detected.path,
        checkedAt,
        message: `${this.config.displayName} CLI detected at ${detected.path}`,
      };
    }

    if (defaultMode === "cli") {
      return {
        provider: this.config.provider,
        status: "unavailable",
        cliInstalled: false,
        cliPath: null,
        checkedAt,
        message: `${this.config.cliBinary} CLI not installed on PATH`,
      };
    }

    return {
      provider: this.config.provider,
      status: "healthy",
      cliInstalled: false,
      cliPath: null,
      checkedAt,
      message: `${this.config.cliBinary} CLI not installed; deterministic local execution mode active`,
    };
  }

  private resolveSimulatedFailure(
    accountId: string,
    inputFailure?: RunErrorCode | null,
  ): RunErrorCode | null {
    return (
      inputFailure ?? this.accountFailureHooks.get(accountId) ?? this.defaultSimulateFailure ?? null
    );
  }

  private pushEvent(
    state: InternalRunState,
    type: RunEventType,
    message: string,
    payload: Record<string, unknown> = {},
  ): RunEvent {
    const safeMsg = redactString(message, state.knownSecrets);
    const safePayload = redactSecrets(payload, state.knownSecrets);
    for (const s of safeMsg.excludedSecrets) state.excludedSecrets.add(s);
    for (const s of safePayload.excludedSecrets) state.excludedSecrets.add(s);

    state.eventSeq += 1;
    const event: RunEvent = {
      id: id("revt"),
      runId: state.run.runId,
      taskId: state.run.taskId,
      conversationId: state.run.conversationId,
      sequence: state.eventSeq,
      type,
      provider: this.config.provider,
      accountId: state.run.accountId,
      message: safeMsg.redacted,
      payload: safePayload.redacted,
      occurredAt: new Date().toISOString(),
    };
    state.events.push(event);
    this.notifyWaiters(state);
    return event;
  }

  private notifyWaiters(state: InternalRunState): void {
    const waiters = state.waiters.splice(0, state.waiters.length);
    for (const resolve of waiters) resolve();
  }

  private recordAccountUsage(
    accountId: string,
    model: string,
    inputTokens: number,
    outputTokens: number,
    incrementRunCount: boolean,
  ): { inputTokens: number; outputTokens: number; estimatedCostUsd: number } {
    const rate = this.config.costPer1kTokensUsd ?? 0.003;
    const estimatedCostUsd = Number((((inputTokens + outputTokens) / 1000) * rate).toFixed(6));
    const existing = this.accountUsage.get(accountId) ?? {
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      runCount: 0,
      lastModel: model,
      observedAt: new Date().toISOString(),
    };
    existing.inputTokens += inputTokens;
    existing.outputTokens += outputTokens;
    existing.estimatedCostUsd = Number((existing.estimatedCostUsd + estimatedCostUsd).toFixed(6));
    if (incrementRunCount) existing.runCount += 1;
    existing.lastModel = model;
    existing.observedAt = new Date().toISOString();
    this.accountUsage.set(accountId, existing);
    return { inputTokens, outputTokens, estimatedCostUsd };
  }

  private async inspectWorkspace(state: InternalRunState): Promise<void> {
    if (!state.workspacePath) {
      state.testOutput = `Deterministic verification check passed for ${this.config.provider}`;
      return;
    }

    const gitInfo = await captureGitDiff(state.workspacePath);
    state.baseCommit = gitInfo.baseCommit;
    state.changedFiles = gitInfo.changedFiles;
    state.diffContent = gitInfo.diff || null;
    state.run.changedFilesCount = gitInfo.changedFiles.length;

    let entryCount = 0;
    if (NodeFS.existsSync(state.workspacePath)) {
      try {
        entryCount = NodeFS.readdirSync(state.workspacePath).length;
      } catch {
        entryCount = 0;
      }
    }

    state.run.toolCallCount = (state.run.toolCallCount ?? 0) + 1;
    this.pushEvent(
      state,
      "tool_call",
      `Inspected workspace (${entryCount} top-level entries, ${gitInfo.summary})`,
      {
        tool: "workspace_inspect",
        workspacePath: state.workspacePath,
        isGitRepo: gitInfo.isGitRepo,
        baseCommit: gitInfo.baseCommit,
        branch: gitInfo.branch,
        changedFiles: gitInfo.changedFiles,
        entryCount,
      },
    );

    if (gitInfo.diff || gitInfo.changedFiles.length > 0) {
      this.pushEvent(state, "diff_captured", gitInfo.summary, {
        baseCommit: gitInfo.baseCommit,
        changedFiles: gitInfo.changedFiles,
        diffPreview: gitInfo.diff.slice(0, 2000),
      });
    }

    state.testOutput = `Workspace check (${this.config.provider}): ${gitInfo.summary}; entries=${entryCount}; status=ok`;
    this.pushEvent(state, "test_result", state.testOutput, {
      passed: true,
      summary: state.testOutput,
    });
  }

  private async launchCliMode(
    state: InternalRunState,
    prompt: string,
    input: StartRunInput | ResumeRunInput,
  ): Promise<void> {
    const detected = await detectCliBinary(this.config.cliBinary);
    if (!detected.installed || !this.config.cliBinary) {
      throw new ProviderExecutionError(
        this.config.provider,
        "start_failure",
        `CLI binary "${this.config.cliBinary ?? this.config.provider}" is not installed`,
      );
    }

    const args = this.config.cliArgsBuilder
      ? this.config.cliArgsBuilder(prompt, input)
      : ["-p", prompt];

    const child = NodeChildProcess.spawn(this.config.cliBinary, args, {
      cwd:
        state.workspacePath && NodeFS.existsSync(state.workspacePath)
          ? state.workspacePath
          : process.cwd(),
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    state.childProcess = child;

    const outputChunks: string[] = [];
    child.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      if (!text) return;
      outputChunks.push(text);
      this.pushEvent(state, "message", text, { stream: "stdout" });
    });

    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      if (!text) return;
      this.pushEvent(state, "run_progress", text, { stream: "stderr" });
    });

    child.on("close", (code) => {
      state.childProcess = null;
      if (state.run.status === "cancelled" || state.run.status === "paused") {
        state.closed = true;
        this.notifyWaiters(state);
        return;
      }
      const now = new Date().toISOString();
      state.run.completedAt = now;
      if (code === 0) {
        state.run.status = "completed";
        state.recentSummary = outputChunks.join("\n").slice(0, 1500) || state.recentSummary;
        this.pushEvent(state, "run_completed", `${this.config.displayName} CLI completed`, {
          exitCode: code,
        });
      } else {
        state.run.status = "failed";
        state.run.errorCode = "unknown";
        state.run.error = `${this.config.cliBinary} exited with code ${code}`;
        this.pushEvent(state, "run_failed", state.run.error, {
          exitCode: code,
          errorCode: "unknown",
        });
      }
      state.closed = true;
      this.notifyWaiters(state);
    });
  }

  async startRun(input: StartRunInput): Promise<ProviderRun> {
    const runId = input.runId ?? id("run");
    const model = input.model ?? this.config.defaultModel;
    const mode = input.mode ?? this.config.defaultMode ?? "deterministic";
    const knownSecrets = input.knownSecrets ?? [];

    const simulatedFailure = this.resolveSimulatedFailure(input.accountId, input.simulateFailure);
    if (simulatedFailure === "start_failure") {
      throw new ProviderExecutionError(
        this.config.provider,
        "start_failure",
        `Simulated start_failure on provider ${this.config.provider} (account ${input.accountId})`,
      );
    }

    const sanitizedGoal = redactString(input.goal, knownSecrets);
    const sanitizedHandoff = input.handoffContext
      ? redactSecrets(input.handoffContext, knownSecrets)
      : null;

    const nativeSessionId = `${this.config.provider}_sess_${id("s").slice(2, 14)}`;
    const startedAt = new Date().toISOString();

    const providerRun: ProviderRun = {
      runId,
      taskId: input.taskId,
      conversationId: input.conversationId,
      provider: this.config.provider,
      accountId: input.accountId,
      model,
      nativeSessionId,
      status: "running",
      startedAt,
      completedAt: null,
      toolCallCount: 0,
      changedFilesCount: 0,
    };

    const excludedSecrets = new Set<string>([
      ...sanitizedGoal.excludedSecrets,
      ...(sanitizedHandoff?.excludedSecrets ?? []),
      ...(sanitizedHandoff?.redacted.excludedSecrets ?? []),
    ]);

    const state: InternalRunState = {
      run: providerRun,
      goal: sanitizedGoal.redacted,
      acceptanceCriteria: [
        ...(input.acceptanceCriteria ?? sanitizedHandoff?.redacted.acceptanceCriteria ?? []),
      ],
      userConstraints: [
        ...(input.userConstraints ?? sanitizedHandoff?.redacted.userConstraints ?? []),
      ],
      decisions: [...(sanitizedHandoff?.redacted.decisions ?? [])],
      openQuestions: [...(sanitizedHandoff?.redacted.openQuestions ?? [])],
      nextActions: [
        ...(sanitizedHandoff?.redacted.nextActions ?? ["Complete goal and verify results"]),
      ],
      permissionMode:
        input.permissionMode ?? sanitizedHandoff?.redacted.permissionMode ?? "workspace_write",
      riskFlags: [...(sanitizedHandoff?.redacted.riskFlags ?? [])],
      excludedSecrets,
      knownSecrets: [...knownSecrets],
      workspacePath: input.workspacePath ?? null,
      worktreeId: input.worktreeId ?? sanitizedHandoff?.redacted.worktreeId ?? null,
      baseCommit: sanitizedHandoff?.redacted.baseCommit ?? null,
      diffContent: null,
      testOutput: null,
      changedFiles: [],
      recentSummary: sanitizedHandoff?.redacted.recentSummary
        ? `Continued from ${sanitizedHandoff.redacted.sourceRunId}: ${sanitizedHandoff.redacted.recentSummary}`
        : `Started ${this.config.displayName} run for goal: ${sanitizedGoal.redacted}`,
      injectedHandoff: sanitizedHandoff?.redacted ?? null,
      events: [],
      eventSeq: 0,
      waiters: [],
      closed: false,
    };

    this.runs.set(runId, state);
    this.sessions.set(nativeSessionId, state);

    this.pushEvent(
      state,
      "run_started",
      `${this.config.displayName} started run ${runId} (${model})`,
      {
        model,
        nativeSessionId,
        mode,
        hasHandoffContext: Boolean(sanitizedHandoff),
      },
    );

    if (sanitizedHandoff) {
      this.pushEvent(
        state,
        "message",
        `Injected HandoffContext from ${sanitizedHandoff.redacted.sourceRunId} (decisions=${sanitizedHandoff.redacted.decisions.length}, nextActions=${sanitizedHandoff.redacted.nextActions.length})`,
        {
          handoffContextSchemaVersion: sanitizedHandoff.redacted.schemaVersion,
          sourceRunId: sanitizedHandoff.redacted.sourceRunId,
          diffArtifactId: sanitizedHandoff.redacted.diffArtifactId,
          testArtifactId: sanitizedHandoff.redacted.testArtifactId,
          decisions: sanitizedHandoff.redacted.decisions,
          nextActions: sanitizedHandoff.redacted.nextActions,
          excludedSecrets: Array.from(state.excludedSecrets),
        },
      );
    }

    if (mode === "cli") {
      const prompt = formatHandoffPrompt(state.goal, state.injectedHandoff);
      await this.launchCliMode(state, prompt, input);
      return structuredClone(state.run);
    }

    await this.inspectWorkspace(state);

    const promptText = formatHandoffPrompt(state.goal, state.injectedHandoff);
    const inputTokens = estimateTokens(promptText);
    const outputTokens = estimateTokens(state.recentSummary + (state.testOutput ?? ""));
    const usage = this.recordAccountUsage(input.accountId, model, inputTokens, outputTokens, true);
    state.run.usage = usage;

    this.pushEvent(state, "usage_recorded", `Recorded ${inputTokens + outputTokens} tokens`, {
      ...usage,
    });

    if (simulatedFailure) {
      const errorMessage = `Simulated ${simulatedFailure} on ${this.config.provider} (account ${input.accountId})`;
      state.run.status = "failed";
      state.run.errorCode = simulatedFailure;
      state.run.error = errorMessage;
      state.run.completedAt = new Date().toISOString();
      this.pushEvent(state, "run_failed", errorMessage, { errorCode: simulatedFailure });
      state.closed = true;
      this.notifyWaiters(state);
      return structuredClone(state.run);
    }

    state.decisions.push(
      `${this.config.displayName} analyzed "${state.goal.slice(0, 80)}" using model ${model}`,
    );
    state.recentSummary = `${this.config.displayName} (${model}) executed workspace inspection and prepared changes for: ${state.goal}`;
    this.pushEvent(state, "message", state.recentSummary, {
      provider: this.config.provider,
      model,
      decisions: state.decisions,
    });

    if (input.autoComplete) {
      await this.completeRun(runId);
    }

    return structuredClone(state.run);
  }

  async resumeRun(input: ResumeRunInput): Promise<ProviderRun> {
    const simulatedFailure = this.resolveSimulatedFailure(input.accountId, input.simulateFailure);
    if (simulatedFailure === "start_failure") {
      throw new ProviderExecutionError(
        this.config.provider,
        "start_failure",
        `Simulated resume start_failure on provider ${this.config.provider} (account ${input.accountId})`,
      );
    }

    const previousState = this.sessions.get(input.nativeSessionId);
    const runId = input.runId ?? id("run");
    const model = input.model ?? previousState?.run.model ?? this.config.defaultModel;
    const knownSecrets = [...(input.knownSecrets ?? []), ...(previousState?.knownSecrets ?? [])];
    const sanitizedPrompt = input.prompt ? redactString(input.prompt, knownSecrets) : null;
    const sanitizedHandoff = input.handoffContext
      ? redactSecrets(input.handoffContext, knownSecrets)
      : null;

    const startedAt = new Date().toISOString();
    const providerRun: ProviderRun = {
      runId,
      taskId: input.taskId,
      conversationId: input.conversationId,
      provider: this.config.provider,
      accountId: input.accountId,
      model,
      nativeSessionId: input.nativeSessionId,
      status: "running",
      startedAt,
      completedAt: null,
      toolCallCount: previousState?.run.toolCallCount ?? 0,
      changedFilesCount: previousState?.run.changedFilesCount ?? 0,
    };

    const excludedSecrets = new Set<string>([
      ...(previousState ? Array.from(previousState.excludedSecrets) : []),
      ...(sanitizedPrompt?.excludedSecrets ?? []),
      ...(sanitizedHandoff?.excludedSecrets ?? []),
      ...(sanitizedHandoff?.redacted.excludedSecrets ?? []),
    ]);

    const goal =
      sanitizedHandoff?.redacted.goal ??
      previousState?.goal ??
      sanitizedPrompt?.redacted ??
      "Resumed task";
    const state: InternalRunState = {
      run: providerRun,
      goal,
      acceptanceCriteria: [
        ...(sanitizedHandoff?.redacted.acceptanceCriteria ??
          previousState?.acceptanceCriteria ??
          []),
      ],
      userConstraints: [
        ...(sanitizedHandoff?.redacted.userConstraints ?? previousState?.userConstraints ?? []),
      ],
      decisions: [...(sanitizedHandoff?.redacted.decisions ?? previousState?.decisions ?? [])],
      openQuestions: [
        ...(sanitizedHandoff?.redacted.openQuestions ?? previousState?.openQuestions ?? []),
      ],
      nextActions: [
        ...(sanitizedHandoff?.redacted.nextActions ?? previousState?.nextActions ?? []),
      ],
      permissionMode:
        sanitizedHandoff?.redacted.permissionMode ??
        previousState?.permissionMode ??
        "workspace_write",
      riskFlags: [...(sanitizedHandoff?.redacted.riskFlags ?? previousState?.riskFlags ?? [])],
      excludedSecrets,
      knownSecrets,
      workspacePath: input.workspacePath ?? previousState?.workspacePath ?? null,
      worktreeId:
        input.worktreeId ??
        sanitizedHandoff?.redacted.worktreeId ??
        previousState?.worktreeId ??
        null,
      baseCommit: sanitizedHandoff?.redacted.baseCommit ?? previousState?.baseCommit ?? null,
      diffContent: previousState?.diffContent ?? null,
      testOutput: previousState?.testOutput ?? null,
      changedFiles: [...(previousState?.changedFiles ?? [])],
      recentSummary:
        sanitizedPrompt?.redacted ??
        sanitizedHandoff?.redacted.recentSummary ??
        previousState?.recentSummary ??
        `Resumed native session ${input.nativeSessionId}`,
      injectedHandoff: sanitizedHandoff?.redacted ?? previousState?.injectedHandoff ?? null,
      events: [],
      eventSeq: 0,
      waiters: [],
      closed: false,
    };

    this.runs.set(runId, state);
    this.sessions.set(input.nativeSessionId, state);

    this.pushEvent(
      state,
      "run_resumed",
      `${this.config.displayName} natively resumed session ${input.nativeSessionId} as run ${runId}`,
      {
        nativeSessionId: input.nativeSessionId,
        model,
        nativeResume: true,
        prompt: sanitizedPrompt?.redacted ?? null,
      },
    );

    const usage = this.recordAccountUsage(
      input.accountId,
      model,
      estimateTokens(goal + (sanitizedPrompt?.redacted ?? "")),
      estimateTokens(state.recentSummary),
      true,
    );
    state.run.usage = usage;
    this.pushEvent(state, "usage_recorded", "Recorded resume usage", { ...usage });

    if (simulatedFailure) {
      const errorMessage = `Simulated ${simulatedFailure} during resume on ${this.config.provider}`;
      state.run.status = "failed";
      state.run.errorCode = simulatedFailure;
      state.run.error = errorMessage;
      state.run.completedAt = new Date().toISOString();
      this.pushEvent(state, "run_failed", errorMessage, { errorCode: simulatedFailure });
      state.closed = true;
      this.notifyWaiters(state);
      return structuredClone(state.run);
    }

    if (input.autoComplete) {
      await this.completeRun(runId);
    }

    return structuredClone(state.run);
  }

  async *streamEvents(runId: string): AsyncIterable<RunEvent> {
    const state = this.runs.get(runId);
    if (!state) {
      throw new Error(`Provider run ${runId} not found on ${this.config.provider}`);
    }

    let cursor = 0;
    while (true) {
      while (cursor < state.events.length) {
        const evt = state.events[cursor];
        cursor += 1;
        if (evt) yield structuredClone(evt);
      }

      if (state.closed || this.isTerminalOrPaused(state.run.status)) {
        return;
      }

      await new Promise<void>((resolve) => {
        state.waiters.push(resolve);
      });
    }
  }

  private isTerminalOrPaused(status: RunStatus): boolean {
    return (
      status === "completed" || status === "failed" || status === "cancelled" || status === "paused"
    );
  }

  async pauseRun(runId: string): Promise<void> {
    const state = this.runs.get(runId);
    if (!state) return;
    if (
      state.run.status === "completed" ||
      state.run.status === "cancelled" ||
      state.run.status === "failed"
    ) {
      return;
    }
    if (state.childProcess && !state.childProcess.killed) {
      state.childProcess.kill("SIGSTOP");
    }
    state.run.status = "paused";
    this.pushEvent(state, "run_paused", `${this.config.displayName} paused run ${runId}`, {
      nativeSessionId: state.run.nativeSessionId,
    });
    this.notifyWaiters(state);
  }

  async cancelRun(runId: string): Promise<void> {
    const state = this.runs.get(runId);
    if (!state) return;
    if (state.childProcess && !state.childProcess.killed) {
      state.childProcess.kill("SIGTERM");
    }
    state.run.status = "cancelled";
    state.run.completedAt = new Date().toISOString();
    this.pushEvent(state, "run_cancelled", `${this.config.displayName} cancelled run ${runId}`);
    state.closed = true;
    this.notifyWaiters(state);
  }

  async completeRun(runId: string, summary?: string): Promise<ProviderRun> {
    const state = this.runs.get(runId);
    if (!state) {
      throw new Error(`Provider run ${runId} not found on ${this.config.provider}`);
    }
    if (summary) {
      const safe = redactString(summary, state.knownSecrets);
      for (const s of safe.excludedSecrets) state.excludedSecrets.add(s);
      state.recentSummary = safe.redacted;
    }
    state.run.status = "completed";
    state.run.completedAt = new Date().toISOString();
    this.pushEvent(state, "run_completed", state.recentSummary, {
      nativeSessionId: state.run.nativeSessionId,
      usage: state.run.usage ?? null,
    });
    state.closed = true;
    this.notifyWaiters(state);
    return structuredClone(state.run);
  }

  async failRun(runId: string, errorCode: string, message: string): Promise<ProviderRun> {
    const state = this.runs.get(runId);
    if (!state) {
      throw new Error(`Provider run ${runId} not found on ${this.config.provider}`);
    }
    const safe = redactString(message, state.knownSecrets);
    state.run.status = "failed";
    state.run.errorCode = errorCode as RunErrorCode;
    state.run.error = safe.redacted;
    state.run.completedAt = new Date().toISOString();
    this.pushEvent(state, "run_failed", safe.redacted, { errorCode });
    state.closed = true;
    this.notifyWaiters(state);
    return structuredClone(state.run);
  }

  async snapshotContext(runId: string): Promise<ContextSnapshot> {
    const state = this.runs.get(runId);
    if (!state) {
      return {
        runId,
        provider: this.config.provider,
        nativeSessionId: null,
        goal: "",
        acceptanceCriteria: [],
        userConstraints: [],
        decisions: [],
        baseCommit: null,
        diffContent: null,
        testOutput: null,
        changedFiles: [],
        recentSummary: `No in-memory provider state for run ${runId}`,
        openQuestions: [],
        nextActions: [],
        permissionMode: "workspace_write",
        riskFlags: [],
        excludedSecrets: [],
        capturedAt: new Date().toISOString(),
      };
    }

    if (state.workspacePath) {
      const gitInfo = await captureGitDiff(state.workspacePath);
      if (gitInfo.isGitRepo) {
        state.baseCommit = gitInfo.baseCommit;
        state.changedFiles = gitInfo.changedFiles;
        state.diffContent = gitInfo.diff || state.diffContent;
      }
    }

    const rawSnapshot: ContextSnapshot = {
      runId: state.run.runId,
      provider: this.config.provider,
      nativeSessionId: state.run.nativeSessionId,
      goal: state.goal,
      acceptanceCriteria: [...state.acceptanceCriteria],
      userConstraints: [...state.userConstraints],
      decisions: [...state.decisions],
      baseCommit: state.baseCommit,
      diffContent: state.diffContent,
      testOutput: state.testOutput,
      changedFiles: [...state.changedFiles],
      recentSummary: state.recentSummary,
      openQuestions: [...state.openQuestions],
      nextActions: [...state.nextActions],
      permissionMode: state.permissionMode,
      riskFlags: [...state.riskFlags],
      excludedSecrets: Array.from(state.excludedSecrets).sort(),
      capturedAt: new Date().toISOString(),
    };

    const { redacted, excludedSecrets } = redactSecrets(rawSnapshot, state.knownSecrets);
    redacted.excludedSecrets = Array.from(
      new Set([...redacted.excludedSecrets, ...excludedSecrets]),
    ).sort();
    return redacted;
  }

  async getUsage(accountId: string): Promise<UsageSnapshot> {
    const state = this.accountUsage.get(accountId);
    if (!state) {
      return {
        accountId,
        provider: this.config.provider,
        model: null,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        runCount: 0,
        observedAt: new Date().toISOString(),
      };
    }
    return {
      accountId,
      provider: this.config.provider,
      model: state.lastModel,
      inputTokens: state.inputTokens,
      outputTokens: state.outputTokens,
      totalTokens: state.inputTokens + state.outputTokens,
      estimatedCostUsd: state.estimatedCostUsd,
      runCount: state.runCount,
      observedAt: state.observedAt,
    };
  }

  getBufferedEvents(runId: string): RunEvent[] {
    const state = this.runs.get(runId);
    return state ? state.events.map((e) => structuredClone(e)) : [];
  }
}

export class ClaudeProviderAdapter extends LocalCliProviderAdapter {
  constructor(overrides: Partial<LocalCliProviderConfig> = {}) {
    super({
      provider: "claude",
      displayName: "Claude Code",
      models: ["claude-sonnet-4-5", "claude-opus-4-1", "claude-3-7-sonnet"],
      defaultModel: "claude-sonnet-4-5",
      tools: ["read", "write", "shell", "git", "test", "review"],
      cliBinary: "claude",
      cliArgsBuilder: (prompt) => ["-p", prompt, "--output-format", "text"],
      supportsNativeResume: true,
      defaultMode: "deterministic",
      costPer1kTokensUsd: 0.006,
      ...overrides,
    });
  }
}

export class CodexProviderAdapter extends LocalCliProviderAdapter {
  constructor(overrides: Partial<LocalCliProviderConfig> = {}) {
    super({
      provider: "codex",
      displayName: "OpenAI Codex",
      models: ["gpt-5-codex", "o3-codex", "gpt-4.1"],
      defaultModel: "gpt-5-codex",
      tools: ["read", "write", "shell", "git", "test", "patch"],
      cliBinary: "codex",
      cliArgsBuilder: (prompt) => ["exec", prompt],
      supportsNativeResume: true,
      defaultMode: "deterministic",
      costPer1kTokensUsd: 0.005,
      ...overrides,
    });
  }
}

export class LocalProviderAdapter extends LocalCliProviderAdapter {
  constructor(overrides: Partial<LocalCliProviderConfig> = {}) {
    super({
      provider: "local",
      displayName: "Botvis Local Worker",
      models: ["botvis-local-v1"],
      defaultModel: "botvis-local-v1",
      tools: ["read", "write", "shell", "git", "test", "inspect"],
      cliBinary: null,
      supportsNativeResume: true,
      defaultMode: "deterministic",
      costPer1kTokensUsd: 0,
      ...overrides,
    });
  }
}

export class AntigravityProviderAdapter extends LocalCliProviderAdapter {
  constructor(overrides: Partial<LocalCliProviderConfig> = {}) {
    super({
      provider: "antigravity",
      displayName: "Antigravity",
      models: ["gemini-2.5-pro", "gemini-2.5-flash"],
      defaultModel: "gemini-2.5-pro",
      tools: ["read", "write", "shell", "git", "browser", "test"],
      cliBinary: "agy",
      supportsNativeResume: true,
      defaultMode: "deterministic",
      costPer1kTokensUsd: 0.004,
      ...overrides,
    });
  }
}

export class OpenCodeProviderAdapter extends LocalCliProviderAdapter {
  constructor(overrides: Partial<LocalCliProviderConfig> = {}) {
    super({
      provider: "opencode",
      displayName: "OpenCode",
      models: ["opencode-default", "claude-sonnet-4-5", "gpt-5-codex"],
      defaultModel: "opencode-default",
      tools: ["read", "write", "shell", "git", "test"],
      cliBinary: "opencode",
      supportsNativeResume: true,
      defaultMode: "deterministic",
      costPer1kTokensUsd: 0.003,
      ...overrides,
    });
  }
}

export function createDefaultProviderRegistry(
  options: {
    defaultMode?: ProviderExecutionMode | undefined;
  } = {},
): ProviderRegistry {
  const registry = new ProviderRegistry();
  const modeOverride = options.defaultMode ? { defaultMode: options.defaultMode } : {};
  registry.register("claude", new ClaudeProviderAdapter(modeOverride));
  registry.register("codex", new CodexProviderAdapter(modeOverride));
  registry.register("local", new LocalProviderAdapter(modeOverride));
  registry.register("antigravity", new AntigravityProviderAdapter(modeOverride));
  registry.register("opencode", new OpenCodeProviderAdapter(modeOverride));
  return registry;
}
