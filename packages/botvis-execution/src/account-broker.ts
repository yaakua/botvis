// @effect-diagnostics globalDate:off extendsNativeError:off
import { id } from "./id.ts";
import {
  assertValidCredentialRef,
  containsPlaintextSecret,
  KeychainService,
  PlaintextSecretError,
} from "./keychain.ts";
import type { ProviderRegistry } from "./providers/adapter.ts";
import {
  MemoryExecutionPersistence,
  type AccountHealth,
  type AccountLease,
  type AgentAccount,
  type BudgetPeriod,
  type BudgetPolicy,
  type BudgetScope,
  type ExecutionPersistence,
  type ProviderHealth,
  type QuotaConfidence,
  type QuotaSnapshot,
  type QuotaWindow,
  type UsageLedgerEntry,
} from "./types.ts";

export class AccountUnavailableError extends Error {
  readonly code = "ACCOUNT_UNAVAILABLE";

  constructor(message: string) {
    super(message);
    this.name = "AccountUnavailableError";
  }
}

export class AccountConcurrencyError extends Error {
  readonly code = "ACCOUNT_CONCURRENCY_LIMIT";
  readonly accountId: string;
  readonly activeCount: number;
  readonly maxConcurrentRuns: number;

  constructor(accountId: string, activeCount: number, maxConcurrentRuns: number) {
    super(
      `Account "${accountId}" has reached maxConcurrentRuns (${activeCount}/${maxConcurrentRuns})`,
    );
    this.name = "AccountConcurrencyError";
    this.accountId = accountId;
    this.activeCount = activeCount;
    this.maxConcurrentRuns = maxConcurrentRuns;
  }
}

export class BudgetExceededError extends Error {
  readonly code = "BUDGET_EXCEEDED";
  readonly violations: string[];

  constructor(violations: string[]) {
    super(`Budget limit exceeded: ${violations.join("; ")}`);
    this.name = "BudgetExceededError";
    this.violations = violations;
  }
}

export interface AccountBrokerOptions {
  persistence?: ExecutionPersistence | undefined;
  keychain?: KeychainService | undefined;
  providerRegistry?: ProviderRegistry | undefined;
  defaultLeaseTtlMs?: number | undefined;
  staleQuotaThresholdMs?: number | undefined;
  now?: (() => Date) | undefined;
}

export interface RegisterAccountInput {
  id?: string | undefined;
  provider: string;
  displayName: string;
  credentialRef: string;
  hostId?: string | undefined;
  enabled?: boolean | undefined;
  health?: AccountHealth | undefined;
  maxConcurrentRuns?: number | undefined;
  models?: string[] | undefined;
  priority?: number | undefined;
}

export interface RecordQuotaSnapshotInput {
  accountId: string;
  provider?: string | undefined;
  model?: string | null | undefined;
  window: QuotaWindow;
  remaining: number | null;
  resetAt?: string | null | undefined;
  observedAt?: string | undefined;
  confidence?: QuotaConfidence | undefined;
}

export interface SetBudgetPolicyInput {
  id?: string | undefined;
  scope: BudgetScope;
  scopeId: string;
  limitUsd: number;
  spentUsd?: number | undefined;
  period?: BudgetPeriod | undefined;
  hardLimit?: boolean | undefined;
  requireApprovalAboveUsd?: number | null | undefined;
}

export interface BudgetCheckParams {
  estimatedCostUsd: number;
  workspaceId?: string | undefined;
  botId?: string | undefined;
  projectId?: string | undefined;
}

export interface BudgetCheckResult {
  allowed: boolean;
  requiresApproval: boolean;
  violations: string[];
  warnings: string[];
}

export interface AccountSelectionCriteria {
  runId: string;
  provider?: string | undefined;
  preferredAccountId?: string | undefined;
  excludeAccountIds?: string[] | undefined;
  model?: string | undefined;
  requiredTools?: string[] | undefined;
  requireNativeResume?: boolean | undefined;
  estimatedCostUsd?: number | undefined;
  workspaceId?: string | undefined;
  botId?: string | undefined;
  projectId?: string | undefined;
  ttlMs?: number | undefined;
}

export interface AccountSelectionResult {
  account: AgentAccount;
  lease: AccountLease;
  provider: string;
  model: string;
  budgetWarnings: string[];
  requiresApproval: boolean;
}

export interface AccountHealthCheckReport {
  accountId: string;
  provider: string;
  previousHealth: AccountHealth;
  health: AccountHealth;
  credentialPresent: boolean;
  providerHealth: ProviderHealth | null;
  quotaExhausted: boolean;
  activeLeases: number;
  checkedAt: string;
  reasons: string[];
}

export interface AccountUsageDetail {
  account: AgentAccount;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  runCount: number;
  activeLeases: number;
  latestQuotas: QuotaSnapshot[];
  quotaExhausted: boolean;
}

export interface GlobalUsageSummary {
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  totalEstimatedCostUsd: number;
  totalRuns: number;
  activeLeases: number;
  byAccount: AccountUsageDetail[];
  byProvider: Record<
    string,
    {
      provider: string;
      accountCount: number;
      healthyAccounts: number;
      activeLeases: number;
      totalTokens: number;
      estimatedCostUsd: number;
    }
  >;
  budgets: BudgetPolicy[];
  observedAt: string;
}

export interface RecordUsageInput {
  accountId: string;
  provider?: string | undefined;
  model?: string | null | undefined;
  runId?: string | null | undefined;
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  estimatedCostUsd?: number | undefined;
  workspaceId?: string | undefined;
  botId?: string | undefined;
  projectId?: string | undefined;
}

const DEFAULT_LEASE_TTL_MS = 30 * 60 * 1000;
const DEFAULT_STALE_QUOTA_MS = 60 * 60 * 1000;

/**
 * Manages credential-ref accounts, quota snapshots, atomic concurrency leases,
 * multi-scope USD budgets, and capability/health/quota failover selection.
 */
export class AccountBroker {
  private readonly persistence: ExecutionPersistence;
  private readonly keychain: KeychainService;
  private readonly providerRegistry: ProviderRegistry | undefined;
  private readonly defaultLeaseTtlMs: number;
  private readonly staleQuotaThresholdMs: number;
  private readonly now: () => Date;

  constructor(options: AccountBrokerOptions = {}) {
    this.persistence = options.persistence ?? new MemoryExecutionPersistence();
    this.keychain = options.keychain ?? new KeychainService();
    this.providerRegistry = options.providerRegistry;
    this.defaultLeaseTtlMs = options.defaultLeaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
    this.staleQuotaThresholdMs = options.staleQuotaThresholdMs ?? DEFAULT_STALE_QUOTA_MS;
    this.now = options.now ?? (() => new Date());
  }

  registerAccount(input: RegisterAccountInput): AgentAccount {
    assertValidCredentialRef(input.credentialRef);
    if (containsPlaintextSecret(input.displayName)) {
      throw new PlaintextSecretError("displayName must not contain plaintext secrets");
    }

    const maxConcurrentRuns = input.maxConcurrentRuns ?? 1;
    if (!Number.isInteger(maxConcurrentRuns) || maxConcurrentRuns < 1) {
      throw new Error("maxConcurrentRuns must be an integer >= 1");
    }

    const nowIso = this.now().toISOString();
    const account: AgentAccount = {
      id: input.id ?? id("acct"),
      provider: input.provider.toLowerCase(),
      displayName: input.displayName.trim(),
      credentialRef: input.credentialRef.trim(),
      hostId: input.hostId ?? "local",
      enabled: input.enabled ?? true,
      health: input.health ?? (input.enabled === false ? "disabled" : "healthy"),
      maxConcurrentRuns,
      models: input.models ? [...input.models] : undefined,
      priority: input.priority ?? 0,
      lastHealthCheckAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.persistence.saveAccount(account);
    return account;
  }

  getAccount(accountId: string): AgentAccount | null {
    return this.persistence.getAccount(accountId);
  }

  listAccounts(
    filter: {
      provider?: string | undefined;
      enabledOnly?: boolean | undefined;
      health?: AccountHealth | undefined;
    } = {},
  ): AgentAccount[] {
    return this.persistence.listAccounts().filter((account) => {
      if (filter.provider && account.provider !== filter.provider.toLowerCase()) return false;
      if (filter.enabledOnly && !account.enabled) return false;
      if (filter.health && account.health !== filter.health) return false;
      return true;
    });
  }

  setAccountEnabled(accountId: string, enabled: boolean): AgentAccount {
    const existing = this.persistence.getAccount(accountId);
    if (!existing) throw new AccountUnavailableError(`Account "${accountId}" not found`);
    const updated: AgentAccount = {
      ...existing,
      enabled,
      health: enabled ? (existing.health === "disabled" ? "healthy" : existing.health) : "disabled",
      updatedAt: this.now().toISOString(),
    };
    this.persistence.saveAccount(updated);
    return updated;
  }

  setAccountHealth(accountId: string, health: AccountHealth): AgentAccount {
    const existing = this.persistence.getAccount(accountId);
    if (!existing) throw new AccountUnavailableError(`Account "${accountId}" not found`);
    const updated: AgentAccount = {
      ...existing,
      health,
      enabled: health === "disabled" ? false : existing.enabled,
      updatedAt: this.now().toISOString(),
    };
    this.persistence.saveAccount(updated);
    return updated;
  }

  removeAccount(accountId: string, options: { force?: boolean | undefined } = {}): boolean {
    const nowIso = this.now().toISOString();
    this.cleanupExpiredLeases(nowIso);
    const active = this.persistence.listAccountLeases({ accountId, activeOnly: true, nowIso });
    if (active.length > 0 && !options.force) {
      throw new Error(
        `Cannot remove account "${accountId}" while ${active.length} active lease(s) exist`,
      );
    }
    for (const lease of active) {
      this.persistence.updateAccountLease({ ...lease, releasedAt: nowIso });
    }
    return this.persistence.deleteAccount(accountId);
  }

  /**
   * Resolves the account secret on-demand in memory via KeychainService (never persisted).
   */
  async resolveCredential(accountId: string): Promise<string | null> {
    const account = this.persistence.getAccount(accountId);
    if (!account) return null;
    return this.keychain.getSecret(account.credentialRef);
  }

  recordQuotaSnapshot(input: RecordQuotaSnapshotInput): QuotaSnapshot {
    const account = this.persistence.getAccount(input.accountId);
    const provider = (input.provider ?? account?.provider ?? "unknown").toLowerCase();
    const snapshot: QuotaSnapshot = {
      id: id("qsnap"),
      accountId: input.accountId,
      provider,
      model: input.model ?? null,
      window: input.window,
      remaining: input.remaining,
      resetAt: input.resetAt ?? null,
      observedAt: input.observedAt ?? this.now().toISOString(),
      confidence: input.confidence ?? "reported",
    };
    return this.persistence.saveQuotaSnapshot(snapshot);
  }

  listQuotaSnapshots(accountId?: string): QuotaSnapshot[] {
    return this.persistence.listQuotaSnapshots(accountId);
  }

  getLatestQuotaSnapshots(accountId: string): QuotaSnapshot[] {
    const nowMs = this.now().getTime();
    const snapshots = this.persistence.listQuotaSnapshots(accountId);
    const latestByKey = new Map<string, QuotaSnapshot>();

    for (const snap of snapshots) {
      const key = `${snap.window}:${snap.model ?? "*"}`;
      const existing = latestByKey.get(key);
      if (!existing || snap.observedAt >= existing.observedAt) {
        latestByKey.set(key, snap);
      }
    }

    return Array.from(latestByKey.values()).map((snap) => {
      const ageMs = nowMs - Date.parse(snap.observedAt);
      if (ageMs > this.staleQuotaThresholdMs && snap.confidence !== "stale") {
        return { ...snap, confidence: "stale" as const };
      }
      return snap;
    });
  }

  isAccountQuotaExhausted(accountId: string, model?: string | null): boolean {
    const nowIso = this.now().toISOString();
    const latest = this.getLatestQuotaSnapshots(accountId);
    for (const snap of latest) {
      if (snap.model !== null && model && snap.model !== model) continue;
      if (snap.resetAt && snap.resetAt <= nowIso) continue;
      if (snap.remaining !== null && snap.remaining <= 0) {
        return true;
      }
    }
    return false;
  }

  private remainingQuotaScore(accountId: string, model?: string | null): number {
    const nowIso = this.now().toISOString();
    const latest = this.getLatestQuotaSnapshots(accountId).filter(
      (s) =>
        (s.model === null || !model || s.model === model) && (!s.resetAt || s.resetAt > nowIso),
    );
    const numeric = latest
      .map((s) => s.remaining)
      .filter((v): v is number => typeof v === "number");
    if (numeric.length === 0) return Number.MAX_SAFE_INTEGER;
    return Math.min(...numeric);
  }

  setBudgetPolicy(input: SetBudgetPolicyInput): BudgetPolicy {
    const existing = this.persistence.getBudget(input.scope, input.scopeId);
    const policy: BudgetPolicy = {
      id: input.id ?? existing?.id ?? id("budget"),
      scope: input.scope,
      scopeId: input.scopeId,
      limitUsd: input.limitUsd,
      spentUsd: input.spentUsd ?? existing?.spentUsd ?? 0,
      period: input.period ?? existing?.period ?? "monthly",
      hardLimit: input.hardLimit ?? existing?.hardLimit ?? true,
      requireApprovalAboveUsd:
        input.requireApprovalAboveUsd ?? existing?.requireApprovalAboveUsd ?? null,
      updatedAt: this.now().toISOString(),
    };
    this.persistence.saveBudget(policy);
    return policy;
  }

  listBudgetPolicies(filter?: {
    scope?: BudgetScope | undefined;
    scopeId?: string | undefined;
  }): BudgetPolicy[] {
    return this.persistence.listBudgets(filter);
  }

  checkBudgets(params: BudgetCheckParams): BudgetCheckResult {
    const scopesToCheck: Array<{ scope: BudgetScope; scopeId: string }> = [
      { scope: "global", scopeId: "global" },
    ];
    if (params.workspaceId) scopesToCheck.push({ scope: "workspace", scopeId: params.workspaceId });
    if (params.botId) scopesToCheck.push({ scope: "bot", scopeId: params.botId });
    if (params.projectId) scopesToCheck.push({ scope: "project", scopeId: params.projectId });

    const violations: string[] = [];
    const warnings: string[] = [];
    let requiresApproval = false;

    for (const target of scopesToCheck) {
      const policy = this.persistence.getBudget(target.scope, target.scopeId);
      if (!policy) continue;
      const projected = policy.spentUsd + params.estimatedCostUsd;
      if (
        policy.requireApprovalAboveUsd !== null &&
        policy.requireApprovalAboveUsd !== undefined &&
        params.estimatedCostUsd >= policy.requireApprovalAboveUsd
      ) {
        requiresApproval = true;
        warnings.push(
          `Estimated cost $${params.estimatedCostUsd.toFixed(4)} reaches approval threshold ($${policy.requireApprovalAboveUsd}) on ${policy.scope}:${policy.scopeId}`,
        );
      }

      if (projected > policy.limitUsd) {
        const msg = `${policy.scope}:${policy.scopeId} budget exceeded ($${projected.toFixed(4)} / $${policy.limitUsd.toFixed(2)})`;
        if (policy.hardLimit) {
          violations.push(msg);
        } else {
          requiresApproval = true;
          warnings.push(msg);
        }
      } else if (policy.limitUsd > 0 && projected >= policy.limitUsd * 0.85) {
        warnings.push(
          `${policy.scope}:${policy.scopeId} budget at ${Math.round((projected / policy.limitUsd) * 100)}%`,
        );
      }
    }

    return {
      allowed: violations.length === 0,
      requiresApproval,
      violations,
      warnings,
    };
  }

  recordSpend(params: {
    amountUsd: number;
    workspaceId?: string | undefined;
    botId?: string | undefined;
    projectId?: string | undefined;
  }): void {
    if (!params.amountUsd || params.amountUsd <= 0) return;
    const scopes: Array<{ scope: BudgetScope; scopeId: string }> = [
      { scope: "global", scopeId: "global" },
    ];
    if (params.workspaceId) scopes.push({ scope: "workspace", scopeId: params.workspaceId });
    if (params.botId) scopes.push({ scope: "bot", scopeId: params.botId });
    if (params.projectId) scopes.push({ scope: "project", scopeId: params.projectId });

    const nowIso = this.now().toISOString();
    for (const target of scopes) {
      const policy = this.persistence.getBudget(target.scope, target.scopeId);
      if (!policy) continue;
      this.persistence.saveBudget({
        ...policy,
        spentUsd: Number((policy.spentUsd + params.amountUsd).toFixed(6)),
        updatedAt: nowIso,
      });
    }
  }

  cleanupExpiredLeases(nowIso?: string): number {
    return this.persistence.cleanupExpiredAccountLeases(nowIso ?? this.now().toISOString());
  }

  listActiveLeases(accountId?: string): AccountLease[] {
    return this.persistence.listAccountLeases({
      accountId,
      activeOnly: true,
      nowIso: this.now().toISOString(),
    });
  }

  reserveLease(params: {
    accountId: string;
    runId: string;
    ttlMs?: number | undefined;
    estimatedCost?: number | null | undefined;
  }): AccountLease {
    const now = this.now();
    const nowIso = now.toISOString();
    const expiresAt = new Date(
      now.getTime() + (params.ttlMs ?? this.defaultLeaseTtlMs),
    ).toISOString();

    const result = this.persistence.reserveAccountLeaseAtomic({
      id: id("alease"),
      accountId: params.accountId,
      runId: params.runId,
      reservedAt: nowIso,
      expiresAt,
      estimatedCost: params.estimatedCost ?? null,
      nowIso,
    });

    if (!result.ok || !result.lease) {
      if (result.reason === "concurrency_limit") {
        throw new AccountConcurrencyError(
          params.accountId,
          result.activeCount ?? 0,
          result.maxConcurrentRuns ?? 1,
        );
      }
      throw new AccountUnavailableError(
        `Unable to reserve lease on account "${params.accountId}": ${result.reason ?? "unknown"}`,
      );
    }

    return result.lease;
  }

  renewLease(leaseId: string, ttlMs?: number): AccountLease {
    const existing = this.persistence.getAccountLease(leaseId);
    if (!existing) throw new Error(`AccountLease ${leaseId} not found`);
    if (existing.releasedAt !== null)
      throw new Error(`AccountLease ${leaseId} is already released`);
    const updated: AccountLease = {
      ...existing,
      expiresAt: new Date(this.now().getTime() + (ttlMs ?? this.defaultLeaseTtlMs)).toISOString(),
    };
    this.persistence.updateAccountLease(updated);
    return updated;
  }

  releaseLease(leaseId: string): AccountLease | null {
    const existing = this.persistence.getAccountLease(leaseId);
    if (!existing) return null;
    if (existing.releasedAt !== null) return existing;
    const released: AccountLease = {
      ...existing,
      releasedAt: this.now().toISOString(),
    };
    this.persistence.updateAccountLease(released);
    return released;
  }

  releaseLeasesForRun(runId: string): number {
    const nowIso = this.now().toISOString();
    const active = this.persistence.listAccountLeases({ runId, activeOnly: true, nowIso });
    for (const lease of active) {
      this.persistence.updateAccountLease({ ...lease, releasedAt: nowIso });
    }
    return active.length;
  }

  /**
   * Section 11.4 Selection Pipeline:
   * Filter provider capabilities -> model/tool requirements -> account health ->
   * concurrency limit -> quota snapshot -> budget check -> atomic lease reservation.
   */
  async selectAndReserveAccount(
    criteria: AccountSelectionCriteria,
  ): Promise<AccountSelectionResult> {
    const nowIso = this.now().toISOString();
    this.cleanupExpiredLeases(nowIso);

    const estimatedCostUsd = criteria.estimatedCostUsd ?? 0;
    const budgetCheck = this.checkBudgets({
      estimatedCostUsd,
      workspaceId: criteria.workspaceId,
      botId: criteria.botId,
      projectId: criteria.projectId,
    });
    if (!budgetCheck.allowed) {
      throw new BudgetExceededError(budgetCheck.violations);
    }

    const excluded = new Set(criteria.excludeAccountIds ?? []);
    const requestedProvider = criteria.provider?.toLowerCase();

    const providerCapsMap = new Map<
      string,
      { models: string[]; defaultModel: string; tools: string[]; supportsNativeResume: boolean }
    >();
    if (this.providerRegistry) {
      const capsList = await this.providerRegistry.listCapabilities();
      for (const caps of capsList) {
        providerCapsMap.set(caps.provider.toLowerCase(), {
          models: caps.models,
          defaultModel: caps.defaultModel,
          tools: caps.tools,
          supportsNativeResume: caps.supportsNativeResume,
        });
      }
    }

    const allAccounts = this.persistence.listAccounts();
    const eligible: Array<{
      account: AgentAccount;
      activeCount: number;
      quotaScore: number;
      resolvedModel: string;
    }> = [];

    for (const account of allAccounts) {
      if (excluded.has(account.id)) continue;
      if (requestedProvider && account.provider !== requestedProvider) continue;
      if (!account.enabled || account.health === "disabled" || account.health === "expired")
        continue;

      const caps = providerCapsMap.get(account.provider);
      if (this.providerRegistry && !caps) continue;

      if (criteria.requireNativeResume && caps && !caps.supportsNativeResume) continue;

      if (criteria.requiredTools && criteria.requiredTools.length > 0 && caps) {
        const toolSet = new Set(caps.tools);
        if (!criteria.requiredTools.every((t) => toolSet.has(t))) continue;
      }

      const supportedModels = account.models ?? caps?.models ?? [];
      if (
        criteria.model &&
        supportedModels.length > 0 &&
        !supportedModels.includes(criteria.model)
      ) {
        continue;
      }
      const resolvedModel =
        criteria.model ??
        account.models?.[0] ??
        caps?.defaultModel ??
        `${account.provider}-default`;

      const activeCount = this.persistence.listAccountLeases({
        accountId: account.id,
        activeOnly: true,
        nowIso,
      }).length;
      if (activeCount >= account.maxConcurrentRuns) continue;

      if (this.isAccountQuotaExhausted(account.id, resolvedModel)) continue;

      eligible.push({
        account,
        activeCount,
        quotaScore: this.remainingQuotaScore(account.id, resolvedModel),
        resolvedModel,
      });
    }

    if (eligible.length === 0) {
      throw new AccountUnavailableError(
        `No eligible account available${requestedProvider ? ` for provider "${requestedProvider}"` : ""}${
          criteria.model ? ` (model=${criteria.model})` : ""
        }`,
      );
    }

    eligible.sort((a, b) => {
      if (criteria.preferredAccountId) {
        const aPref = a.account.id === criteria.preferredAccountId ? 1 : 0;
        const bPref = b.account.id === criteria.preferredAccountId ? 1 : 0;
        if (aPref !== bPref) return bPref - aPref;
      }

      const aHealthy = a.account.health === "healthy" ? 1 : 0;
      const bHealthy = b.account.health === "healthy" ? 1 : 0;
      if (aHealthy !== bHealthy) return bHealthy - aHealthy;

      const aPri = a.account.priority ?? 0;
      const bPri = b.account.priority ?? 0;
      if (aPri !== bPri) return bPri - aPri;

      if (a.quotaScore !== b.quotaScore) return b.quotaScore - a.quotaScore;

      return a.activeCount - b.activeCount;
    });

    let lastError: unknown;
    for (const candidate of eligible) {
      try {
        const lease = this.reserveLease({
          accountId: candidate.account.id,
          runId: criteria.runId,
          ttlMs: criteria.ttlMs,
          estimatedCost: criteria.estimatedCostUsd ?? null,
        });
        return {
          account: candidate.account,
          lease,
          provider: candidate.account.provider,
          model: candidate.resolvedModel,
          budgetWarnings: budgetCheck.warnings,
          requiresApproval: budgetCheck.requiresApproval,
        };
      } catch (error) {
        lastError = error;
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new AccountUnavailableError("Failed to reserve lease on any eligible account");
  }

  /**
   * Selects a failover account excluding the failed account.
   * Prefers another healthy account on the same provider first, then falls back across providers.
   */
  async selectFailoverCandidate(params: {
    runId: string;
    failedAccountId: string;
    failedProvider?: string | undefined;
    preferSameProvider?: boolean | undefined;
    excludeAccountIds?: string[] | undefined;
    model?: string | undefined;
    requiredTools?: string[] | undefined;
    estimatedCostUsd?: number | undefined;
    workspaceId?: string | undefined;
    botId?: string | undefined;
    projectId?: string | undefined;
  }): Promise<AccountSelectionResult> {
    const excludeAccountIds = Array.from(
      new Set([params.failedAccountId, ...(params.excludeAccountIds ?? [])]),
    );

    if (params.preferSameProvider !== false && params.failedProvider) {
      try {
        return await this.selectAndReserveAccount({
          runId: params.runId,
          provider: params.failedProvider,
          excludeAccountIds,
          model: params.model,
          requiredTools: params.requiredTools,
          estimatedCostUsd: params.estimatedCostUsd,
          workspaceId: params.workspaceId,
          botId: params.botId,
          projectId: params.projectId,
        });
      } catch (error) {
        if (error instanceof BudgetExceededError) throw error;
      }
    }

    return this.selectAndReserveAccount({
      runId: params.runId,
      excludeAccountIds,
      requiredTools: params.requiredTools,
      estimatedCostUsd: params.estimatedCostUsd,
      workspaceId: params.workspaceId,
      botId: params.botId,
      projectId: params.projectId,
    });
  }

  async healthCheckAccount(accountId: string): Promise<AccountHealthCheckReport> {
    const account = this.persistence.getAccount(accountId);
    if (!account) {
      throw new AccountUnavailableError(`Account "${accountId}" not found`);
    }

    const checkedAt = this.now().toISOString();
    const reasons: string[] = [];
    const previousHealth = account.health;

    const providerAdapter = this.providerRegistry?.get(account.provider);
    const providerHealth = providerAdapter ? await providerAdapter.healthCheck() : null;
    const credentialPresent = await this.keychain.hasSecret(account.credentialRef);
    const quotaExhausted = this.isAccountQuotaExhausted(account.id);
    const activeLeases = this.listActiveLeases(account.id).length;

    let nextHealth: AccountHealth = "healthy";
    if (!account.enabled) {
      nextHealth = "disabled";
      reasons.push("Account is disabled");
    } else if (previousHealth === "expired" && !credentialPresent) {
      nextHealth = "expired";
      reasons.push("Account credential is expired or missing from Keychain");
    } else if (providerHealth && providerHealth.status === "unavailable") {
      nextHealth = "degraded";
      reasons.push(providerHealth.message ?? `Provider ${account.provider} unavailable`);
    } else if (quotaExhausted) {
      nextHealth = "degraded";
      reasons.push("Latest quota snapshot reports 0 remaining");
    } else if (!credentialPresent && account.credentialRef.startsWith("env:")) {
      nextHealth = "degraded";
      reasons.push(`Environment credential ${account.credentialRef} is not set`);
    }

    const updated: AgentAccount = {
      ...account,
      health: nextHealth,
      lastHealthCheckAt: checkedAt,
      updatedAt: checkedAt,
    };
    this.persistence.saveAccount(updated);

    return {
      accountId: account.id,
      provider: account.provider,
      previousHealth,
      health: nextHealth,
      credentialPresent,
      providerHealth,
      quotaExhausted,
      activeLeases,
      checkedAt,
      reasons,
    };
  }

  recordUsage(input: RecordUsageInput): UsageLedgerEntry {
    const account = this.persistence.getAccount(input.accountId);
    const nowIso = this.now().toISOString();
    const entry: UsageLedgerEntry = {
      id: id("usage"),
      accountId: input.accountId,
      provider: (input.provider ?? account?.provider ?? "unknown").toLowerCase(),
      model: input.model ?? null,
      runId: input.runId ?? null,
      inputTokens: input.inputTokens ?? 0,
      outputTokens: input.outputTokens ?? 0,
      estimatedCostUsd: input.estimatedCostUsd ?? 0,
      recordedAt: nowIso,
    };
    this.persistence.saveUsageEntry(entry);

    if (entry.estimatedCostUsd > 0) {
      this.recordSpend({
        amountUsd: entry.estimatedCostUsd,
        workspaceId: input.workspaceId,
        botId: input.botId,
        projectId: input.projectId,
      });
    }

    return entry;
  }

  getAccountUsage(accountId: string): AccountUsageDetail {
    const account = this.persistence.getAccount(accountId);
    if (!account) {
      throw new AccountUnavailableError(`Account "${accountId}" not found`);
    }

    const entries = this.persistence.listUsageEntries(accountId);
    let inputTokens = 0;
    let outputTokens = 0;
    let estimatedCostUsd = 0;
    const runIds = new Set<string>();

    for (const entry of entries) {
      inputTokens += entry.inputTokens;
      outputTokens += entry.outputTokens;
      estimatedCostUsd += entry.estimatedCostUsd;
      if (entry.runId) runIds.add(entry.runId);
    }

    const latestQuotas = this.getLatestQuotaSnapshots(accountId);
    return {
      account,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      estimatedCostUsd: Number(estimatedCostUsd.toFixed(6)),
      runCount: runIds.size || entries.length,
      activeLeases: this.listActiveLeases(accountId).length,
      latestQuotas,
      quotaExhausted: this.isAccountQuotaExhausted(accountId),
    };
  }

  getUsageSummary(): GlobalUsageSummary {
    const accounts = this.persistence.listAccounts();
    const byAccount = accounts.map((acct) => this.getAccountUsage(acct.id));

    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalEstimatedCostUsd = 0;
    let totalRuns = 0;
    let activeLeases = 0;

    const byProvider: GlobalUsageSummary["byProvider"] = {};

    for (const detail of byAccount) {
      totalInputTokens += detail.inputTokens;
      totalOutputTokens += detail.outputTokens;
      totalEstimatedCostUsd += detail.estimatedCostUsd;
      totalRuns += detail.runCount;
      activeLeases += detail.activeLeases;

      const p = detail.account.provider;
      let providerBucket = byProvider[p];
      if (!providerBucket) {
        providerBucket = {
          provider: p,
          accountCount: 0,
          healthyAccounts: 0,
          activeLeases: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
        };
        byProvider[p] = providerBucket;
      }
      providerBucket.accountCount += 1;
      if (detail.account.enabled && detail.account.health === "healthy") {
        providerBucket.healthyAccounts += 1;
      }
      providerBucket.activeLeases += detail.activeLeases;
      providerBucket.totalTokens += detail.totalTokens;
      providerBucket.estimatedCostUsd = Number(
        (providerBucket.estimatedCostUsd + detail.estimatedCostUsd).toFixed(6),
      );
    }

    return {
      totalInputTokens,
      totalOutputTokens,
      totalTokens: totalInputTokens + totalOutputTokens,
      totalEstimatedCostUsd: Number(totalEstimatedCostUsd.toFixed(6)),
      totalRuns,
      activeLeases,
      byAccount,
      byProvider,
      budgets: this.persistence.listBudgets(),
      observedAt: this.now().toISOString(),
    };
  }
}
