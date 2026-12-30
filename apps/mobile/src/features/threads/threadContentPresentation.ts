import { type EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import {
  classifyThreadSyncDiagnostic,
  type EnvironmentThreadStatus,
  type ThreadSyncCategory,
  type ThreadSyncDiagnosticReason,
  type ThreadSyncDiagnostics,
} from "@t3tools/client-runtime/state/threads";
import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";

export type ThreadContentPresentation =
  | { readonly kind: "ready" }
  | { readonly kind: "loading" }
  | {
      readonly kind: "unavailable";
      readonly title: string;
      readonly detail: string;
    };

export interface ThreadLoadingDiagnosticDisplay {
  readonly category: ThreadSyncCategory;
  readonly reason: ThreadSyncDiagnosticReason;
  /** Primary short status suitable for both header subtitle and loading pill. */
  readonly label: string;
  /** Secondary cause tag that explicitly distinguishes network vs data loading vs local rendering. */
  readonly causeLabel: string;
}

export function projectThreadContentPresentation(input: {
  readonly hasDetail: boolean;
  readonly detailError: string | null;
  readonly detailDeleted: boolean;
  readonly connectionState: EnvironmentConnectionPhase;
  readonly resolve?: MessageResolver;
}): ThreadContentPresentation {
  const resolve = input.resolve ?? m;
  if (input.hasDetail) {
    return { kind: "ready" };
  }
  if (input.detailDeleted) {
    return {
      kind: "unavailable",
      title: resolve(msg("Thread unavailable")),
      detail: resolve(msg("This thread was deleted or is no longer available.")),
    };
  }
  if (input.detailError !== null) {
    return {
      kind: "unavailable",
      title: resolve(msg("Could not load conversation")),
      detail: input.detailError,
    };
  }
  if (
    input.connectionState === "connected" ||
    input.connectionState === "connecting" ||
    input.connectionState === "reconnecting"
  ) {
    return { kind: "loading" };
  }
  return {
    kind: "unavailable",
    title: resolve(msg("Messages not cached")),
    detail: resolve(msg("Reconnect this environment to load the conversation.")),
  };
}

export const THREAD_FEED_LOADING_SHOW_DELAY_MS = 250;

export type ThreadFeedLoadingDelayState = {
  readonly key: string;
  readonly startedAt: number | null;
};

export function isThreadFeedWaitingForContent(input: {
  readonly presentationKind: ThreadContentPresentation["kind"];
  readonly presentedFeedLength: number;
  readonly hasWorktreeSetup: boolean;
  readonly hasActiveWork: boolean;
  readonly settling: boolean;
}): boolean {
  const loadingEmptyFeed =
    input.presentationKind === "loading" &&
    input.presentedFeedLength === 0 &&
    !input.hasWorktreeSetup &&
    !input.hasActiveWork;
  return loadingEmptyFeed || input.settling;
}

export function stepThreadFeedLoadingDelay(
  state: ThreadFeedLoadingDelayState | null,
  input: {
    readonly key: string;
    readonly waiting: boolean;
  },
  now: () => number,
): ThreadFeedLoadingDelayState {
  if (!input.waiting) {
    if (state !== null && state.key === input.key && state.startedAt === null) return state;
    return { key: input.key, startedAt: null };
  }
  if (state !== null && state.key === input.key && state.startedAt !== null) {
    return state;
  }
  return { key: input.key, startedAt: now() };
}

export function threadFeedLoadingDeadline(
  state: ThreadFeedLoadingDelayState,
  delayMs: number = THREAD_FEED_LOADING_SHOW_DELAY_MS,
): number | null {
  return state.startedAt === null ? null : state.startedAt + delayMs;
}

export function formatThreadSyncDiagnostic(
  input: {
    readonly status: EnvironmentThreadStatus;
    readonly hasDetail: boolean;
    readonly connectionState: EnvironmentConnectionPhase;
    readonly connectionAwaitingApproval?: boolean | undefined;
    readonly syncDiagnostics?: ThreadSyncDiagnostics | undefined;
    readonly rendering?: boolean | undefined;
  },
  resolve: MessageResolver = m,
): ThreadLoadingDiagnosticDisplay | null {
  const classified = classifyThreadSyncDiagnostic(input);
  if (classified === null) return null;

  switch (classified.reason) {
    case "offline":
      return {
        category: "network",
        reason: classified.reason,
        label: resolve(msg("Network offline")),
        causeLabel: resolve(msg("Network · Check connection")),
      };
    case "awaiting-approval":
      return {
        category: "network",
        reason: classified.reason,
        label: resolve(msg("Awaiting device approval")),
        causeLabel: resolve(msg("Network · Waiting for host approval")),
      };
    case "reconnecting-relay":
      return {
        category: "network",
        reason: classified.reason,
        label: resolve(msg("Reconnecting relay…")),
        causeLabel: resolve(msg("Network · Relay connection recovering")),
      };
    case "reconnecting-direct":
      return {
        category: "network",
        reason: classified.reason,
        label: resolve(msg("Reconnecting host…")),
        causeLabel: resolve(msg("Network · Host connection recovering")),
      };
    case "connecting-relay":
      return {
        category: "network",
        reason: classified.reason,
        label: resolve(msg("Connecting via relay…")),
        causeLabel: resolve(msg("Network · Connecting to relay")),
      };
    case "connecting-direct":
      return {
        category: "network",
        reason: classified.reason,
        label: resolve(msg("Connecting to host…")),
        causeLabel: resolve(msg("Network · Connecting to host")),
      };
    case "retrying-fetch":
      return {
        category: "network",
        reason: classified.reason,
        label: resolve(msg("Network slow, retrying…")),
        causeLabel: resolve(msg("Network · Retrying transfer")),
      };
    case "reading-cache":
      return {
        category: "data",
        reason: classified.reason,
        label: resolve(msg("Reading local cache…")),
        causeLabel: resolve(msg("Data · Local cache")),
      };
    case "fetching-relay":
      return {
        category: "data",
        reason: classified.reason,
        label: resolve(msg("Fetching messages via relay…")),
        causeLabel: resolve(msg("Data · Pulling from host via relay")),
      };
    case "fetching-direct":
      return {
        category: "data",
        reason: classified.reason,
        label: resolve(msg("Loading messages from host…")),
        causeLabel: resolve(msg("Data · Loading from host")),
      };
    case "syncing-relay":
      return {
        category: "data",
        reason: classified.reason,
        label: resolve(msg("Syncing via relay…")),
        causeLabel: resolve(msg("Data · Syncing updates via relay")),
      };
    case "syncing-direct":
      return {
        category: "data",
        reason: classified.reason,
        label: resolve(msg("Syncing messages…")),
        causeLabel: resolve(msg("Data · Syncing updates from host")),
      };
    case "rendering-messages":
      return {
        category: "rendering",
        reason: classified.reason,
        label: resolve(msg("Rendering messages…")),
        causeLabel: resolve(msg("Local · Rendering loaded messages")),
      };
  }
}

export function threadSyncStatusLabel(
  status: EnvironmentThreadStatus,
  presentation: ThreadContentPresentation["kind"],
  resolve: MessageResolver = m,
  options?: {
    readonly connectionState?: EnvironmentConnectionPhase | undefined;
    readonly connectionAwaitingApproval?: boolean | undefined;
    readonly syncDiagnostics?: ThreadSyncDiagnostics | undefined;
  },
): string | null {
  if (status !== "empty" && status !== "cached" && status !== "synchronizing") return null;
  if (options?.syncDiagnostics !== undefined || options?.connectionState !== undefined) {
    const diagnostic = formatThreadSyncDiagnostic(
      {
        status,
        hasDetail: presentation === "ready",
        connectionState: options.connectionState ?? "connected",
        connectionAwaitingApproval: options.connectionAwaitingApproval,
        syncDiagnostics: options.syncDiagnostics,
      },
      resolve,
    );
    if (diagnostic !== null) {
      return diagnostic.label;
    }
  }
  if (presentation === "ready") return resolve(msg("Syncing messages…"));
  return presentation === "loading" ? resolve(msg("Loading messages…")) : null;
}
