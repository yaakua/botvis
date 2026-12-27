import { describe, expect, it } from "@effect/vitest";

import { classifyThreadSyncDiagnostic } from "./threadSyncDiagnostics.ts";

describe("classifyThreadSyncDiagnostic", () => {
  it("reports local rendering whenever the UI is laying out arrived messages", () => {
    expect(
      classifyThreadSyncDiagnostic({
        status: "synchronizing",
        hasDetail: true,
        connectionState: "connected",
        syncDiagnostics: { stage: "syncing-events", transport: "relay", fallbackCount: 0 },
        rendering: true,
      }),
    ).toEqual({
      category: "rendering",
      reason: "rendering-messages",
      transport: "relay",
    });
  });

  it("returns null once the thread is live or deleted", () => {
    expect(
      classifyThreadSyncDiagnostic({
        status: "live",
        hasDetail: true,
        connectionState: "connected",
      }),
    ).toBeNull();
    expect(
      classifyThreadSyncDiagnostic({
        status: "deleted",
        hasDetail: false,
        connectionState: "connected",
      }),
    ).toBeNull();
  });

  it("classifies offline, connecting, reconnecting, and fallback retries as network issues", () => {
    expect(
      classifyThreadSyncDiagnostic({
        status: "synchronizing",
        hasDetail: false,
        connectionState: "offline",
        syncDiagnostics: { stage: "waiting-network", transport: "relay", fallbackCount: 0 },
      }),
    ).toEqual({
      category: "network",
      reason: "offline",
      transport: "relay",
    });

    expect(
      classifyThreadSyncDiagnostic({
        status: "synchronizing",
        hasDetail: false,
        connectionState: "reconnecting",
        syncDiagnostics: { stage: "waiting-network", transport: "relay", fallbackCount: 0 },
      }),
    ).toEqual({
      category: "network",
      reason: "reconnecting-relay",
      transport: "relay",
    });

    expect(
      classifyThreadSyncDiagnostic({
        status: "synchronizing",
        hasDetail: false,
        connectionState: "connecting",
        syncDiagnostics: { stage: "waiting-network", transport: "direct", fallbackCount: 0 },
      }),
    ).toEqual({
      category: "network",
      reason: "connecting-direct",
      transport: "direct",
    });

    expect(
      classifyThreadSyncDiagnostic({
        status: "synchronizing",
        hasDetail: false,
        connectionState: "connected",
        syncDiagnostics: { stage: "fetching-ws-snapshot", transport: "relay", fallbackCount: 1 },
      }),
    ).toEqual({
      category: "network",
      reason: "retrying-fetch",
      transport: "relay",
    });
  });

  it("classifies cache reads, initial snapshot fetches, and delta syncs as data loading", () => {
    expect(
      classifyThreadSyncDiagnostic({
        status: "synchronizing",
        hasDetail: false,
        connectionState: "connected",
        syncDiagnostics: { stage: "reading-cache", transport: "relay", fallbackCount: 0 },
      }),
    ).toEqual({
      category: "data",
      reason: "reading-cache",
      transport: "relay",
    });

    expect(
      classifyThreadSyncDiagnostic({
        status: "synchronizing",
        hasDetail: false,
        connectionState: "connected",
        syncDiagnostics: { stage: "fetching-ws-snapshot", transport: "relay", fallbackCount: 0 },
      }),
    ).toEqual({
      category: "data",
      reason: "fetching-relay",
      transport: "relay",
    });

    expect(
      classifyThreadSyncDiagnostic({
        status: "synchronizing",
        hasDetail: true,
        connectionState: "connected",
        syncDiagnostics: { stage: "syncing-events", transport: "relay", fallbackCount: 0 },
      }),
    ).toEqual({
      category: "data",
      reason: "syncing-relay",
      transport: "relay",
    });

    expect(
      classifyThreadSyncDiagnostic({
        status: "synchronizing",
        hasDetail: true,
        connectionState: "connected",
        syncDiagnostics: { stage: "syncing-events", transport: "direct", fallbackCount: 0 },
      }),
    ).toEqual({
      category: "data",
      reason: "syncing-direct",
      transport: "direct",
    });
  });
});
