import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  GetTokenChannelStats,
  GetTokenChannelStatsItem,
  GetTokenGateway,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ClockIcon } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  extractGetTokenTtft,
  formatGetTokenMonitorMs,
  formatGetTokenMonitorTime,
  getGetTokenTtftSeverity,
  isGetTokenSnapshotStale,
  summarizeGetTokenHealth,
  type GetTokenLatencySeverity,
  type GetTokenMonitorTone,
} from "./getTokenMonitor.logic";

const POLL_INTERVAL_MS = 30_000;
const RETRY_INTERVAL_MS = 5_000;
const MAX_FAST_RETRIES = 5;

interface CachedGetTokenStats {
  readonly stats: GetTokenChannelStats;
  readonly updatedAtMs: number;
}

const statsCacheByScope = new Map<string, CachedGetTokenStats>();

export function __resetGetTokenChannelStatsCacheForTests() {
  statsCacheByScope.clear();
}

function statsScopeKey(
  environmentId: EnvironmentId | null,
  instanceId: ProviderInstanceId | undefined,
  gateway: GetTokenGateway | undefined,
): string | null {
  if (!environmentId || !instanceId) return null;
  return `${environmentId}:${instanceId}:${gateway ?? "custom"}`;
}

export interface GetTokenChannelStatsState {
  readonly stats: GetTokenChannelStats | null;
  readonly checkedAtMs: number;
  readonly loading: boolean;
  readonly error: boolean;
}

export function useGetTokenChannelStats(input: {
  readonly enabled: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly instanceId: ProviderInstanceId | undefined;
  readonly gateway: GetTokenGateway | undefined;
}): GetTokenChannelStatsState {
  const scopeKey = input.enabled
    ? statsScopeKey(input.environmentId, input.instanceId, input.gateway)
    : null;
  const canRead = useAtomValue(
    serverEnvironment.getTokenChannelStats.permissionAtom(input.environmentId),
  );
  const readStats = useAtomCommand(serverEnvironment.getTokenChannelStats, {
    reportFailure: false,
  });

  const [state, setState] = useState<{
    readonly scopeKey: string | null;
    readonly stats: GetTokenChannelStats | null;
    readonly checkedAtMs: number;
    readonly loading: boolean;
    readonly error: boolean;
  }>(() => {
    const cached = scopeKey ? (statsCacheByScope.get(scopeKey) ?? null) : null;
    return {
      scopeKey,
      stats: cached?.stats ?? null,
      checkedAtMs: cached?.updatedAtMs ?? Date.now(),
      loading: Boolean(scopeKey && cached === null),
      error: false,
    };
  });

  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);
  const failuresRef = useRef(0);
  const activeScopeRef = useRef<string | null>(null);

  const fetchStats = useStableCallback(async () => {
    if (!input.enabled || !canRead || !input.environmentId || !input.instanceId || !scopeKey) {
      return;
    }
    if (typeof document !== "undefined" && document.hidden) {
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const targetScope = scopeKey;

    setState((prev) => {
      const cached = statsCacheByScope.get(targetScope) ?? null;
      const currentStats = prev.scopeKey === targetScope ? prev.stats : (cached?.stats ?? null);
      return {
        scopeKey: targetScope,
        stats: currentStats,
        checkedAtMs: Date.now(),
        loading: currentStats === null,
        error: prev.scopeKey === targetScope ? prev.error : false,
      };
    });

    const result = await readStats(
      {
        environmentId: input.environmentId,
        input: { instanceId: input.instanceId },
      },
      { signal: controller.signal },
    );

    if (controller.signal.aborted || activeScopeRef.current !== targetScope) return;

    const nowMs = Date.now();
    if (result._tag === "Success" && result.value !== null) {
      const incoming = result.value;
      const existing = statsCacheByScope.get(targetScope)?.stats ?? null;
      const nextStats =
        existing && Date.parse(incoming.generatedAt) < Date.parse(existing.generatedAt)
          ? existing
          : incoming;
      statsCacheByScope.set(targetScope, { stats: nextStats, updatedAtMs: nowMs });
      failuresRef.current = 0;
      setState({
        scopeKey: targetScope,
        stats: nextStats,
        checkedAtMs: nowMs,
        loading: false,
        error: false,
      });
    } else {
      failuresRef.current += 1;
      setState((prev) => {
        const cached = statsCacheByScope.get(targetScope) ?? null;
        return {
          scopeKey: targetScope,
          stats: prev.scopeKey === targetScope ? prev.stats : (cached?.stats ?? null),
          checkedAtMs: nowMs,
          loading: false,
          error: true,
        };
      });
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- manages GetToken 30s polling lifecycle and visibility pause while the GetToken tab is mounted
  useEffect(() => {
    activeScopeRef.current = scopeKey;
    if (!input.enabled || !canRead || !scopeKey) {
      abortRef.current?.abort();
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      return;
    }

    let cancelled = false;
    failuresRef.current = 0;

    const scheduleNext = () => {
      if (cancelled) return;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      const delay =
        failuresRef.current > 0 && failuresRef.current <= MAX_FAST_RETRIES
          ? RETRY_INTERVAL_MS
          : POLL_INTERVAL_MS;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        void runCycle();
      }, delay);
    };

    const runCycle = async () => {
      await fetchStats();
      scheduleNext();
    };

    const handleVisibility = () => {
      if (!document.hidden && !cancelled) {
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        void runCycle();
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    void runCycle();

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", handleVisibility);
      abortRef.current?.abort();
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [canRead, fetchStats, input.enabled, scopeKey]);

  const cachedForScope = scopeKey ? (statsCacheByScope.get(scopeKey) ?? null) : null;
  const matchesScope = scopeKey !== null && state.scopeKey === scopeKey;

  return {
    stats: matchesScope ? state.stats : (cachedForScope?.stats ?? null),
    checkedAtMs: matchesScope
      ? state.checkedAtMs
      : (cachedForScope?.updatedAtMs ?? state.checkedAtMs),
    loading: matchesScope ? state.loading : Boolean(scopeKey && cachedForScope === null),
    error: matchesScope ? state.error : false,
  };
}

const HEALTH_TONE_CLASS: Readonly<Record<GetTokenMonitorTone, string>> = {
  good: "text-success-foreground",
  warn: "text-warning-foreground",
  bad: "text-destructive-foreground",
  idle: "text-muted-foreground",
};

const LATENCY_TONE_CLASS: Readonly<Record<GetTokenLatencySeverity, string>> = {
  good: "text-muted-foreground",
  warn: "text-warning-foreground",
  slow: "text-error-foreground",
  critical: "font-semibold text-destructive-foreground",
};

export const GetTokenMonitorBadges = memo(function GetTokenMonitorBadges(props: {
  readonly stats: GetTokenChannelStats | null;
  readonly checkedAtMs: number;
  readonly item: GetTokenChannelStatsItem | null;
  readonly loading: boolean;
  readonly error: boolean;
  readonly compact?: boolean;
  readonly sparklineWidthClass?: string;
}) {
  const gt = useGT();
  const stale = isGetTokenSnapshotStale(props.stats, props.checkedAtMs);
  const summary = summarizeGetTokenHealth(props.item, {
    loading: props.loading,
    error: props.error,
    stale,
  });
  const ttft = extractGetTokenTtft(props.item);
  const showLatency = summary.valid && summary.total > 0 && ttft !== null;

  const compactLabel =
    summary.statusKey === "loading"
      ? "…"
      : summary.statusKey === "unavailable"
        ? gt("N/A")
        : summary.statusKey === "no_data"
          ? "-"
          : summary.statusKey === "partial"
            ? gt("Partial")
            : summary.statusKey === "no_calls"
              ? gt("Idle")
              : summary.rateText;

  const exact = props.item?.attribution === "exact";
  const bins = summary.valid ? props.item!.bins : null;

  const tooltipSummary = summary.valid
    ? [
        gt("Last 30 min: {success} ok, {failure} failed", {
          success: summary.success,
          failure: summary.failure,
        }),
        summary.partial ? gt("Partial stats") : null,
        showLatency
          ? ttft.ms === null
            ? gt("Avg TTFT: no streaming samples")
            : gt("Avg TTFT: {latency} ({samples} samples)", {
                latency: formatGetTokenMonitorMs(ttft.ms),
                samples: ttft.samples ?? 0,
              })
          : null,
        props.stats
          ? gt("Updated {time} (UTC+8)", {
              time: formatGetTokenMonitorTime(props.stats.generatedAt, true),
            })
          : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : props.error
      ? gt("Channel monitoring unavailable")
      : props.loading
        ? gt("Loading 30-minute channel monitoring...")
        : gt("No monitoring data for this channel yet");

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-gettoken-monitor-badges=""
            className="inline-flex shrink-0 items-center gap-1.5"
          >
            <span
              data-gettoken-monitor-health={summary.tone}
              className={cn("inline-flex items-center gap-1", HEALTH_TONE_CLASS[summary.tone])}
            >
              {!props.compact ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    "grid h-2.5 shrink-0 grid-cols-[repeat(30,minmax(0,1fr))] gap-px",
                    props.sparklineWidthClass ?? "w-15",
                  )}
                >
                  {Array.from({ length: 30 }, (_, index) => {
                    const bin = bins?.[index];
                    const total = bin ? bin.success + bin.failure : 0;
                    const rate = exact && total > 0 ? bin!.success / total : null;
                    return (
                      <span
                        key={index}
                        className={cn(
                          "flex h-full flex-col overflow-hidden rounded-none",
                          rate === null && "bg-muted-foreground/20",
                        )}
                      >
                        {rate !== null && 1 - rate > 0 ? (
                          <span
                            className="w-full bg-destructive/85"
                            style={{ flexGrow: 1 - rate }}
                          />
                        ) : null}
                        {rate !== null && rate > 0 ? (
                          <span className="w-full bg-success/85" style={{ flexGrow: rate }} />
                        ) : null}
                      </span>
                    );
                  })}
                </span>
              ) : null}
              <span className="min-w-8 text-right font-mono text-4xs font-semibold leading-none tabular-nums">
                {compactLabel}
              </span>
            </span>

            {showLatency ? (
              <span
                data-gettoken-monitor-latency={
                  ttft.ms === null ? "none" : getGetTokenTtftSeverity(ttft.ms)
                }
                className={cn(
                  "inline-flex items-center gap-0.5 font-mono text-4xs leading-none tabular-nums",
                  ttft.ms === null
                    ? "text-muted-foreground/70"
                    : LATENCY_TONE_CLASS[getGetTokenTtftSeverity(ttft.ms)],
                )}
              >
                <ClockIcon className="size-2.5 shrink-0" aria-hidden />
                <span>{formatGetTokenMonitorMs(ttft.ms)}</span>
              </span>
            ) : null}
          </span>
        }
      />
      <TooltipPopup side="top" align="end">
        {tooltipSummary}
      </TooltipPopup>
    </Tooltip>
  );
});
