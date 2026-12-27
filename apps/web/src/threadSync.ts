import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import {
  classifyThreadSyncDiagnostic,
  type EnvironmentThreadStatus,
  type ThreadSyncCategory,
  type ThreadSyncDiagnostics,
} from "@t3tools/client-runtime/state/threads";
import { msg } from "gt-react";

import { m, type MessageResolver } from "./i18n/messages";

export type ThreadSyncPhase = "loading" | "syncing";

export interface ThreadSyncDisplay {
  readonly category: ThreadSyncCategory;
  readonly label: string;
  readonly causeLabel: string;
}

export function resolveThreadSyncPhase(input: {
  readonly detailExists: boolean;
  readonly shellExists: boolean;
  readonly status: EnvironmentThreadStatus;
}): ThreadSyncPhase | null {
  if (!input.shellExists) {
    return null;
  }

  switch (input.status) {
    case "empty":
    case "cached":
    case "synchronizing":
      return input.detailExists ? "syncing" : "loading";
    case "deleted":
    case "live":
      return null;
  }
}

export function threadSyncLabel(phase: ThreadSyncPhase, resolve: MessageResolver = m): string {
  return phase === "loading"
    ? resolve(msg("Loading messages..."))
    : resolve(msg("Syncing messages..."));
}

export function resolveThreadSyncDisplay(
  input: {
    readonly phase: ThreadSyncPhase;
    readonly status: EnvironmentThreadStatus;
    readonly connectionState?: EnvironmentConnectionPhase | undefined;
    readonly syncDiagnostics?: ThreadSyncDiagnostics | undefined;
  },
  resolve: MessageResolver = m,
): ThreadSyncDisplay {
  const classified = classifyThreadSyncDiagnostic({
    status: input.status,
    hasDetail: input.phase === "syncing",
    connectionState: input.connectionState ?? "connected",
    syncDiagnostics: input.syncDiagnostics,
  });

  if (classified === null) {
    return {
      category: "data",
      label: threadSyncLabel(input.phase, resolve),
      causeLabel:
        input.phase === "loading"
          ? resolve(msg("Data · Loading from host"))
          : resolve(msg("Data · Syncing updates from host")),
    };
  }

  switch (classified.reason) {
    case "offline":
      return {
        category: "network",
        label: resolve(msg("Network offline")),
        causeLabel: resolve(msg("Network · Check connection")),
      };
    case "awaiting-approval":
      return {
        category: "network",
        label: resolve(msg("Awaiting device approval")),
        causeLabel: resolve(msg("Network · Waiting for host approval")),
      };
    case "reconnecting-relay":
      return {
        category: "network",
        label: resolve(msg("Reconnecting relay...")),
        causeLabel: resolve(msg("Network · Relay connection recovering")),
      };
    case "reconnecting-direct":
      return {
        category: "network",
        label: resolve(msg("Reconnecting host...")),
        causeLabel: resolve(msg("Network · Host connection recovering")),
      };
    case "connecting-relay":
      return {
        category: "network",
        label: resolve(msg("Connecting via relay...")),
        causeLabel: resolve(msg("Network · Connecting to relay")),
      };
    case "connecting-direct":
      return {
        category: "network",
        label: resolve(msg("Connecting to host...")),
        causeLabel: resolve(msg("Network · Connecting to host")),
      };
    case "retrying-fetch":
      return {
        category: "network",
        label: resolve(msg("Network slow, retrying...")),
        causeLabel: resolve(msg("Network · Retrying transfer")),
      };
    case "reading-cache":
      return {
        category: "data",
        label: resolve(msg("Reading local cache...")),
        causeLabel: resolve(msg("Data · Local cache")),
      };
    case "fetching-relay":
      return {
        category: "data",
        label: resolve(msg("Fetching messages via relay...")),
        causeLabel: resolve(msg("Data · Pulling from host via relay")),
      };
    case "fetching-direct":
      return {
        category: "data",
        label: resolve(msg("Loading messages from host...")),
        causeLabel: resolve(msg("Data · Loading from host")),
      };
    case "syncing-relay":
      return {
        category: "data",
        label: resolve(msg("Syncing via relay...")),
        causeLabel: resolve(msg("Data · Syncing updates via relay")),
      };
    case "syncing-direct":
      return {
        category: "data",
        label: resolve(msg("Syncing messages...")),
        causeLabel: resolve(msg("Data · Syncing updates from host")),
      };
    case "rendering-messages":
      return {
        category: "rendering",
        label: resolve(msg("Rendering messages...")),
        causeLabel: resolve(msg("Local · Rendering loaded messages")),
      };
  }
}
