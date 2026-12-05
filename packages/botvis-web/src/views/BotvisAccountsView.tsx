import { useCallback, useMemo, useState } from "react";
import {
  ActivityIcon,
  CpuIcon,
  KeyRoundIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  Trash2Icon,
} from "lucide-react";
import type {
  AccountLease,
  AgentAccount,
  AgentAccountHealth,
  QuotaSnapshot,
} from "@botvis/contracts";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { deriveProviderInstanceEntries } from "~/providerInstances";
import { useEnvironmentProviders } from "~/state/environments";

import type { BotvisProviderInfo, UsageSummaryResponse } from "../api.ts";
import { AccountHealthBadge } from "../components/StatusBadges.tsx";
import {
  bumpBotvisEventVersion,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { validateCredentialRef } from "../security.ts";
import { formatRelativeTime, formatShortTimestamp } from "../sorting.ts";

function accountHealthDotClass(health: AgentAccountHealth): string {
  switch (health) {
    case "healthy":
      return "bg-emerald-600 dark:bg-emerald-500";
    case "degraded":
      return "bg-amber-500 dark:bg-amber-400";
    case "expired":
      return "bg-[#E54826] dark:bg-[#FF5A36]";
    default:
      return "bg-muted-foreground/45";
  }
}

function quotaBarToneClass(remainingPct: number | null): string {
  if (remainingPct === null) return "bg-muted-foreground/40";
  if (remainingPct < 20) return "bg-[#E54826] dark:bg-[#FF5A36]";
  if (remainingPct < 50) return "bg-amber-500 dark:bg-amber-400";
  return "bg-emerald-600 dark:bg-emerald-500";
}

function resolveQuotaPct(remaining: number | null): number | null {
  if (remaining === null) return null;
  return remaining <= 1 ? Math.round(remaining * 100) : Math.min(100, Math.round(remaining));
}

export function BotvisAccountsContent() {
  const api = useBotvisApi();
  const t = useBotvisText();
  const providersByEnv = useEnvironmentProviders();

  const [botvisProviders, setBotvisProviders] = useState<BotvisProviderInfo[]>([]);
  const [accounts, setAccounts] = useState<AgentAccount[]>([]);
  const [usage, setUsage] = useState<UsageSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [showAddAccount, setShowAddAccount] = useState(false);
  const [providerInput, setProviderInput] = useState("claude");
  const [displayName, setDisplayName] = useState("");
  const [credentialRef, setCredentialRef] = useState("");
  const [maxConcurrentRuns, setMaxConcurrentRuns] = useState(2);

  const upstreamProviders = useMemo<BotvisProviderInfo[]>(() => {
    const merged: BotvisProviderInfo[] = [];
    const seen = new Set<string>();
    for (const providers of providersByEnv.values()) {
      for (const entry of deriveProviderInstanceEntries(providers)) {
        const key = `${entry.driverKind}:${entry.instanceId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push({
          id: entry.driverKind,
          name: entry.displayName,
          kind: entry.driverKind,
          available: entry.isAvailable && entry.enabled,
          installed: entry.installed,
          authenticated: entry.snapshot.auth.status === "authenticated",
          models: entry.models.map((m) => m.name || m.slug),
          source: "upcomputer",
          detail: `${entry.status} · auth: ${entry.snapshot.auth.status}`,
        });
      }
    }
    return merged;
  }, [providersByEnv]);

  const combinedProviders = useMemo<BotvisProviderInfo[]>(() => {
    const taggedBotvis = botvisProviders.map((provider) => ({
      ...provider,
      source: provider.source ?? ("botvis" as const),
    }));
    const seenIds = new Set(upstreamProviders.map((p) => `${p.source}:${p.id}`));
    return [
      ...upstreamProviders,
      ...taggedBotvis.filter((p) => !seenIds.has(`${p.source}:${p.id}`)),
    ];
  }, [botvisProviders, upstreamProviders]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [provList, accountList, usageSummary] = await Promise.all([
        api.listProviders().catch(() => [] as BotvisProviderInfo[]),
        api.listAccounts().catch(() => [] as AgentAccount[]),
        api.getUsageSummary().catch(() => null),
      ]);
      setBotvisProviders(provList);
      setAccounts(accountList);
      setUsage(usageSummary);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load providers & accounts");
    } finally {
      setLoading(false);
    }
  }, [api]);

  useBotvisRefreshEffect(loadData);

  const credentialValidation = useMemo(
    () => (credentialRef.trim() ? validateCredentialRef(credentialRef) : null),
    [credentialRef],
  );

  const handleAddAccount = async (event: React.FormEvent) => {
    event.preventDefault();
    const check = validateCredentialRef(credentialRef);
    if (!check.ok) {
      setError(check.reason ?? "Plaintext secrets are rejected; provide a credentialRef.");
      return;
    }
    setBusyKey("create-account");
    setError(null);
    try {
      await api.createAccount({
        provider: providerInput.trim(),
        displayName: displayName.trim() || `${providerInput} account`,
        credentialRef: credentialRef.trim(),
        maxConcurrentRuns: Math.max(1, Math.trunc(maxConcurrentRuns)),
        enabled: true,
      });
      setDisplayName("");
      setCredentialRef("");
      setShowAddAccount(false);
      bumpBotvisEventVersion();
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to register account");
    } finally {
      setBusyKey(null);
    }
  };

  const handleAccountHealthCheck = async (accountId: string) => {
    setBusyKey(`health:${accountId}`);
    setError(null);
    try {
      await api.checkAccountHealth(accountId);
      bumpBotvisEventVersion();
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Account health check failed");
    } finally {
      setBusyKey(null);
    }
  };

  const handleReleaseLease = async (lease: AccountLease) => {
    setBusyKey(`lease:${lease.id}`);
    setError(null);
    try {
      await api.releaseRunLease(lease.runId, lease.id);
      bumpBotvisEventVersion();
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to release account lease");
    } finally {
      setBusyKey(null);
    }
  };

  const activeLeases = useMemo(
    () => (usage?.leases ?? []).filter((lease) => lease.releasedAt === null),
    [usage?.leases],
  );

  const quotaSnapshots: QuotaSnapshot[] = usage?.quotaSnapshots ?? [];

  const latestQuotaByAccount = useMemo(() => {
    const map = new Map<string, QuotaSnapshot>();
    for (const snap of quotaSnapshots) {
      if (!map.has(snap.accountId)) {
        map.set(snap.accountId, snap);
      }
    }
    return map;
  }, [quotaSnapshots]);

  const healthyCount = accounts.filter((account) => account.health === "healthy").length;

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {t(
            "Provider readiness, quota utilization snapshots, and ref-only broker accounts.",
            "服务商就绪状态、额度使用快照与仅保存引用的代理账号。",
          )}
        </p>
        <div className="flex items-center gap-1.5">
          <Button size="xs" variant="outline" onClick={() => setShowAddAccount((prev) => !prev)}>
            <PlusIcon className="size-3.5" />
            {t("Add Account Ref", "添加账号引用")}
          </Button>
          <Button size="xs" variant="ghost" disabled={loading} onClick={() => void loadData()}>
            <RefreshCwIcon className="size-3.5" />
            {t("Refresh", "刷新")}
          </Button>
        </div>
      </div>

      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
          {error}
        </div>
      ) : null}

      {/* Hairline-Divided Metric Summary Strip */}
      <section className="grid divide-y divide-border overflow-hidden rounded-lg border border-border bg-card sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-4">
        <div className="px-4 py-3">
          <div className="text-[11px] text-muted-foreground">
            {t("Live Providers", "在线服务商")}
          </div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">
            {combinedProviders.length}
          </div>
          <div className="mt-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
            {upstreamProviders.length} {t("runtime", "运行时")} · {botvisProviders.length}{" "}
            {t("adapters", "适配器")}
          </div>
        </div>

        <div className="px-4 py-3">
          <div className="text-[11px] text-muted-foreground">
            {t("Broker Accounts", "代理账号")}
          </div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">
            {accounts.length}
          </div>
          <div className="mt-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
            {healthyCount} {t("healthy", "健康")} · {t("ref-only", "仅引用")}
          </div>
        </div>

        <div className="px-4 py-3">
          <div className="text-[11px] text-muted-foreground">
            {t("Active Leases", "活跃并发租约")}
          </div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">
            {usage?.activeLeasesCount ?? activeLeases.length}
          </div>
          <div className="mt-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
            {t("Total runs", "累计运行")}: {usage?.totalRuns ?? 0}
          </div>
        </div>

        <div className="px-4 py-3">
          <div className="text-[11px] text-muted-foreground">
            {t("Estimated Spend", "预估费用")}
          </div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">
            ${(usage?.estimatedCostTotal ?? 0).toFixed(2)}
          </div>
          <div className="mt-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
            {quotaSnapshots.length} {t("quota snapshots", "条额度快照")}
          </div>
        </div>
      </section>

      {/* Streamlined Add Account Form with Strict Plaintext Secret Guard */}
      {showAddAccount ? (
        <form
          onSubmit={(e) => void handleAddAccount(e)}
          className="overflow-hidden rounded-lg border border-border bg-card text-xs"
        >
          <div className="flex items-start gap-2.5 border-b border-border bg-warning/8 px-4 py-2.5">
            <ShieldAlertIcon className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
            <div className="space-y-0.5">
              <div className="font-medium text-foreground">
                {t(
                  "Credential Reference Only: Plaintext Secrets Are Blocked",
                  "仅接受凭据引用：系统禁止保存明文密钥",
                )}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t(
                  "Use OS Keychain or environment references such as ",
                  "请使用系统钥匙串或环境变量引用，例如 ",
                )}
                <code className="font-mono text-foreground">keychain://botvis/claude/work</code>,{" "}
                <code className="font-mono text-foreground">env:OPENAI_API_KEY</code>,{" "}
                {t("or ", "或 ")}
                <code className="font-mono text-foreground">oauth:codex-default</code>.{" "}
                {t(
                  "Raw keys (sk-*, ghp_*, Bearer tokens) are rejected client-side and server-side.",
                  "明文密钥（sk-*、ghp_*、Bearer Token）会在客户端和服务端同时拦截。",
                )}
              </div>
            </div>
          </div>

          <div className="grid gap-3 bg-background p-4 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-foreground">
                {t("Provider", "服务商")}
              </span>
              <Input
                size="compact"
                required
                value={providerInput}
                onChange={(e) => setProviderInput(e.target.value)}
                placeholder="claude, codex, opencode, cursor..."
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-medium text-foreground">
                {t("Display Name", "显示名称")}
              </span>
              <Input
                size="compact"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={t("Claude Team Keychain", "Claude 团队钥匙串")}
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-medium text-foreground">
                {t("Credential Reference (credentialRef)", "凭据引用 (credentialRef)")}
              </span>
              <Input
                size="compact"
                font="mono"
                required
                aria-invalid={credentialValidation ? !credentialValidation.ok : undefined}
                value={credentialRef}
                onChange={(e) => setCredentialRef(e.target.value)}
                placeholder="keychain://botvis/claude/default"
              />
              {credentialValidation && !credentialValidation.ok ? (
                <div className="text-[11px] text-destructive-foreground">
                  {credentialValidation.reason}
                </div>
              ) : null}
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-medium text-foreground">
                {t("Max Concurrent Runs", "最大并发运行数")}
              </span>
              <Input
                size="compact"
                type="number"
                min={1}
                max={32}
                value={String(maxConcurrentRuns)}
                onChange={(e) => setMaxConcurrentRuns(Number(e.target.value) || 1)}
              />
            </label>

            <div className="flex items-center justify-end gap-1.5 border-t border-border pt-3 sm:col-span-2">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setShowAddAccount(false)}
              >
                {t("Cancel", "取消")}
              </Button>
              <Button
                type="submit"
                size="xs"
                disabled={
                  busyKey === "create-account" ||
                  !credentialRef.trim() ||
                  (credentialValidation !== null && !credentialValidation.ok)
                }
              >
                {busyKey === "create-account"
                  ? t("Saving...", "保存中...")
                  : t("Register Account", "注册账号")}
              </Button>
            </div>
          </div>
        </form>
      ) : null}

      {/* Provider Matrix */}
      <section className="overflow-hidden rounded-lg border border-border bg-background text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-4 py-2.5">
          <div className="flex items-center gap-2">
            <CpuIcon className="size-3.5 text-muted-foreground" />
            <h2 className="font-semibold text-foreground">{t("Provider Matrix", "服务商矩阵")}</h2>
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {combinedProviders.length}
            </span>
          </div>
          <span className="text-[11px] text-muted-foreground">
            {t(
              "Native runtime providers and Botvis execution adapters",
              "本地运行时服务商与 Botvis 执行适配器",
            )}
          </span>
        </div>

        {combinedProviders.length === 0 ? (
          <div className="px-4 py-10 text-center text-muted-foreground">
            {t(
              "No providers reported yet. Connect a local environment or configure a provider in Settings.",
              "暂未检测到服务商。请连接本地环境或在设置中配置服务商。",
            )}
          </div>
        ) : (
          <div className="grid gap-px bg-border sm:grid-cols-2 lg:grid-cols-3">
            {combinedProviders.map((provider) => (
              <div
                key={`${provider.source ?? "botvis"}:${provider.id}:${provider.name}`}
                className="flex flex-col justify-between gap-2 bg-background p-3.5"
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`size-1.5 shrink-0 rounded-full ${
                          provider.available
                            ? "bg-emerald-600 dark:bg-emerald-500"
                            : "bg-muted-foreground/45"
                        }`}
                      />
                      <span className="truncate text-[13px] font-medium text-foreground">
                        {provider.name}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">
                      {provider.source === "upcomputer"
                        ? t("runtime", "运行时")
                        : t("adapter", "适配器")}
                      {" · "}
                      {provider.available ? t("ready", "就绪") : t("offline", "不可用")}
                    </span>
                  </div>
                  <div className="truncate pl-3.5 font-mono text-[11px] text-muted-foreground">
                    {provider.id}
                    {provider.detail ? ` · ${provider.detail}` : ""}
                  </div>
                </div>

                {provider.models.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1 pl-3.5">
                    {provider.models.slice(0, 3).map((model) => (
                      <span
                        key={model}
                        className="inline-flex items-center rounded border border-border bg-card px-1.5 py-px font-mono text-[10.5px] text-muted-foreground"
                      >
                        {model}
                      </span>
                    ))}
                    {provider.models.length > 3 ? (
                      <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
                        +{provider.models.length - 3}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Agent Accounts Broker Table */}
      <section className="overflow-hidden rounded-lg border border-border bg-background text-xs">
        <div className="flex items-center justify-between gap-2 border-b border-border bg-card px-4 py-2.5">
          <div className="flex items-center gap-2">
            <KeyRoundIcon className="size-3.5 text-muted-foreground" />
            <h2 className="font-semibold text-foreground">{t("Agent Accounts", "代理账号列表")}</h2>
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {accounts.length}
            </span>
          </div>
          <span className="text-[11px] text-muted-foreground">
            {t("Failover & concurrency leasing", "多账号故障转移与并发租约")}
          </span>
        </div>

        {accounts.length === 0 ? (
          <div className="px-4 py-10 text-center text-muted-foreground">
            {t(
              "No broker accounts registered yet. Add a credentialRef to enable multi-account failover and leasing.",
              "暂未注册代理账号。添加凭据引用即可启用多账号故障转移与并发调度。",
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-card/50 text-[11px] text-muted-foreground">
                  <th className="py-2 pr-3 pl-4 font-medium">{t("Account", "账号")}</th>
                  <th className="py-2 pr-3 font-medium">{t("Provider", "服务商")}</th>
                  <th className="py-2 pr-3 font-medium">{t("Credential Ref", "凭据引用")}</th>
                  <th className="py-2 pr-3 font-medium">{t("Health", "健康状态")}</th>
                  <th className="py-2 pr-3 font-medium">{t("Concurrency", "并发占用")}</th>
                  <th className="py-2 pr-3 font-medium">{t("Quota", "剩余额度")}</th>
                  <th className="py-2 pr-4 text-right font-medium">{t("Action", "操作")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {accounts.map((account) => {
                  const leaseCount = activeLeases.filter((l) => l.accountId === account.id).length;
                  const concurrencyPct = Math.min(
                    100,
                    Math.round((leaseCount / Math.max(1, account.maxConcurrentRuns)) * 100),
                  );
                  const latestQuota = latestQuotaByAccount.get(account.id);
                  const quotaPct = latestQuota ? resolveQuotaPct(latestQuota.remaining) : null;

                  return (
                    <tr key={account.id} className="transition-colors hover:bg-muted/25">
                      <td className="py-2.5 pr-3 pl-4">
                        <div className="flex items-center gap-2">
                          <span
                            className={`size-1.5 shrink-0 rounded-full ${accountHealthDotClass(account.health)}`}
                          />
                          <span className="font-medium text-foreground">{account.displayName}</span>
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-[11px] text-muted-foreground">
                        {account.provider}
                      </td>
                      <td className="py-2.5 pr-3">
                        <code className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                          {account.credentialRef}
                        </code>
                      </td>
                      <td className="py-2.5 pr-3">
                        <AccountHealthBadge health={account.health} />
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="flex w-24 flex-col gap-1">
                          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                            {leaseCount} / {account.maxConcurrentRuns}
                          </span>
                          <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                            <div
                              className="h-full rounded-full bg-foreground"
                              style={{
                                width: `${leaseCount > 0 ? Math.max(8, concurrencyPct) : 0}%`,
                              }}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 pr-3">
                        {latestQuota ? (
                          <div className="flex w-24 flex-col gap-1">
                            <span className="font-mono text-[11px] tabular-nums text-foreground">
                              {quotaPct !== null ? `${quotaPct}%` : t("Unknown", "未知")}
                            </span>
                            <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                              <div
                                className={`h-full rounded-full ${quotaBarToneClass(quotaPct)}`}
                                style={{
                                  width: quotaPct !== null ? `${Math.max(4, quotaPct)}%` : "33%",
                                }}
                              />
                            </div>
                          </div>
                        ) : (
                          <span className="font-mono text-[11px] text-muted-foreground">-</span>
                        )}
                      </td>
                      <td className="py-2.5 pr-4 text-right">
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busyKey !== null}
                          onClick={() => void handleAccountHealthCheck(account.id)}
                        >
                          <ActivityIcon className="size-3" />
                          {busyKey === `health:${account.id}`
                            ? t("Checking...", "检查中...")
                            : t("Health Check", "健康检查")}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Hairline-Split Quota Snapshots & Active Concurrency Leases */}
      <div className="grid divide-y divide-border overflow-hidden rounded-lg border border-border bg-background text-xs lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        <section>
          <div className="flex items-center justify-between border-b border-border bg-card px-4 py-2.5">
            <h3 className="font-semibold text-foreground">{t("Quota Snapshots", "额度快照")}</h3>
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {quotaSnapshots.length}
            </span>
          </div>

          {quotaSnapshots.length === 0 ? (
            <div className="px-4 py-10 text-center text-muted-foreground">
              {t(
                "No quota snapshots observed yet. Run an account health check to record one.",
                "暂未记录到额度快照。可执行一次账号健康检查以获取。",
              )}
            </div>
          ) : (
            <div className="divide-y divide-border">
              {quotaSnapshots.map((snap) => {
                const pct = resolveQuotaPct(snap.remaining);
                return (
                  <div
                    key={snap.id ?? `${snap.accountId}:${snap.window}:${snap.observedAt}`}
                    className="space-y-1.5 px-4 py-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="font-medium text-foreground">{snap.provider}</span>
                        <span className="rounded border border-border bg-card px-1.5 py-px font-mono text-[10.5px] text-muted-foreground">
                          {snap.window}
                        </span>
                        <span className="font-mono text-[10.5px] text-muted-foreground">
                          {snap.confidence}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums text-foreground">
                        {pct !== null
                          ? t(`${pct}% remaining`, `剩余 ${pct}%`)
                          : t("Unknown", "未知")}
                      </span>
                    </div>

                    <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className={`h-full rounded-full ${quotaBarToneClass(pct)}`}
                        style={{ width: pct !== null ? `${Math.max(4, pct)}%` : "33%" }}
                      />
                    </div>

                    <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] text-muted-foreground">
                      <span className="truncate">
                        {snap.accountId}
                        {snap.model ? ` · ${snap.model}` : ""}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {snap.resetAt
                          ? `${t("Resets", "重置")} ${formatRelativeTime(snap.resetAt)}`
                          : `${t("Observed", "观测")} ${formatRelativeTime(snap.observedAt)}`}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section>
          <div className="flex items-center justify-between border-b border-border bg-card px-4 py-2.5">
            <h3 className="font-semibold text-foreground">
              {t("Active Concurrency Leases", "活跃并发租约")}
            </h3>
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {activeLeases.length}
            </span>
          </div>

          {activeLeases.length === 0 ? (
            <div className="px-4 py-10 text-center text-muted-foreground">
              {t("No active leases currently held by runs.", "当前没有运行任务占用并发租约。")}
            </div>
          ) : (
            <div className="divide-y divide-border">
              {activeLeases.map((lease) => (
                <div
                  key={lease.id}
                  className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="truncate font-mono text-[11px] font-medium text-foreground">
                      {lease.id} · {lease.accountId}
                    </div>
                    <div className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
                      {t("run", "运行")} {lease.runId} · {t("expires", "过期")}{" "}
                      {formatShortTimestamp(lease.expiresAt)}
                      {lease.estimatedCost !== null ? ` · $${lease.estimatedCost}` : ""}
                    </div>
                  </div>
                  <Button
                    size="xs"
                    variant="destructive-outline"
                    disabled={busyKey !== null}
                    onClick={() => void handleReleaseLease(lease)}
                  >
                    <Trash2Icon className="size-3" />
                    {t("Release", "释放")}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

export default BotvisAccountsContent;
