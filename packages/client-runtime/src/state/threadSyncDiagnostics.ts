import type { EnvironmentConnectionPhase } from "../connection/index.ts";
import type {
  EnvironmentThreadStatus,
  ThreadSyncDiagnostics,
  ThreadSyncTransport,
} from "./threadState.ts";

export type ThreadSyncCategory = "network" | "data" | "rendering";

export type ThreadSyncDiagnosticReason =
  | "offline"
  | "connecting-relay"
  | "connecting-direct"
  | "reconnecting-relay"
  | "reconnecting-direct"
  | "awaiting-approval"
  | "reading-cache"
  | "fetching-relay"
  | "fetching-direct"
  | "retrying-fetch"
  | "syncing-relay"
  | "syncing-direct"
  | "rendering-messages";

export interface ThreadSyncDiagnosticPresentation {
  readonly category: ThreadSyncCategory;
  readonly reason: ThreadSyncDiagnosticReason;
  readonly transport: ThreadSyncTransport | null;
}

export function classifyThreadSyncDiagnostic(input: {
  readonly status: EnvironmentThreadStatus;
  readonly hasDetail: boolean;
  readonly connectionState: EnvironmentConnectionPhase;
  readonly connectionAwaitingApproval?: boolean | undefined;
  readonly syncDiagnostics?: ThreadSyncDiagnostics | undefined;
  readonly rendering?: boolean | undefined;
}): ThreadSyncDiagnosticPresentation | null {
  const transport = input.syncDiagnostics?.transport ?? null;
  const stage = input.syncDiagnostics?.stage ?? "idle";
  const fallbackCount = input.syncDiagnostics?.fallbackCount ?? 0;

  if (input.rendering) {
    return {
      category: "rendering",
      reason: "rendering-messages",
      transport,
    };
  }

  if (input.status === "live" || input.status === "deleted") {
    return null;
  }

  if (input.connectionState === "offline") {
    return {
      category: "network",
      reason: "offline",
      transport,
    };
  }

  if (input.connectionState === "reconnecting") {
    if (input.connectionAwaitingApproval) {
      return {
        category: "network",
        reason: "awaiting-approval",
        transport,
      };
    }
    return {
      category: "network",
      reason: transport === "relay" ? "reconnecting-relay" : "reconnecting-direct",
      transport,
    };
  }

  if (input.connectionState === "connecting" || stage === "waiting-network") {
    return {
      category: "network",
      reason: transport === "relay" ? "connecting-relay" : "connecting-direct",
      transport,
    };
  }

  if (stage === "reading-cache" && !input.hasDetail) {
    return {
      category: "data",
      reason: "reading-cache",
      transport,
    };
  }

  if (!input.hasDetail) {
    if (fallbackCount > 0) {
      return {
        category: "network",
        reason: "retrying-fetch",
        transport,
      };
    }
    return {
      category: "data",
      reason: transport === "relay" ? "fetching-relay" : "fetching-direct",
      transport,
    };
  }

  return {
    category: "data",
    reason: transport === "relay" ? "syncing-relay" : "syncing-direct",
    transport,
  };
}
