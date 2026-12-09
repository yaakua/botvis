import type { EnvironmentId, OrchestrationV2SwarmState, ThreadId } from "@t3tools/contracts";
import { useEffect } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";

const ACTIVE_SWARM_POLL_MS = 2_500;
const IDLE_SWARM_POLL_MS = 8_000;

export function hasActiveSwarmMembers(swarm: OrchestrationV2SwarmState | null): boolean {
  if (!swarm) return false;
  const workers = swarm.members.filter((member) => member.role === "worker");
  const candidates = workers.length > 0 ? workers : swarm.members;
  return candidates.some((member) => member.phase === "working" || member.phase === "waiting");
}

export function useSwarmState(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly enabled: boolean;
  readonly active?: boolean;
}) {
  const { environmentId, threadId, enabled, active = false } = input;
  const queryAtom =
    enabled && environmentId !== null && threadId !== null
      ? orchestrationEnvironment.swarmState({
          environmentId,
          input: { threadId },
        })
      : null;
  const query = useEnvironmentQuery(queryAtom);
  const swarm = query.data?.swarm ?? null;
  const stableRefresh = useStableCallback(query.refresh);

  const isLive = active || hasActiveSwarmMembers(swarm);
  const pollMs = isLive ? ACTIVE_SWARM_POLL_MS : IDLE_SWARM_POLL_MS;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Manages the browser polling timer while the Swarm view or banner is mounted.
  useEffect(() => {
    if (!queryAtom) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") {
        stableRefresh();
      }
    }, pollMs);
    return () => {
      window.clearInterval(timer);
    };
  }, [queryAtom, pollMs, stableRefresh]);

  return {
    swarm,
    isLoading: query.isPending,
    refresh: query.refresh,
  };
}
