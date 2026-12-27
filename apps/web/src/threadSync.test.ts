import { describe, expect, it } from "@effect/vitest";

import { resolveThreadSyncDisplay, resolveThreadSyncPhase } from "./threadSync";

describe("threadSync", () => {
  it("resolves loading vs syncing phases from detail existence and status", () => {
    expect(
      resolveThreadSyncPhase({
        detailExists: false,
        shellExists: true,
        status: "synchronizing",
      }),
    ).toBe("loading");
    expect(
      resolveThreadSyncPhase({
        detailExists: true,
        shellExists: true,
        status: "synchronizing",
      }),
    ).toBe("syncing");
    expect(
      resolveThreadSyncPhase({
        detailExists: true,
        shellExists: true,
        status: "live",
      }),
    ).toBeNull();
  });

  it("distinguishes network vs data loading causes for PC chat status lines", () => {
    expect(
      resolveThreadSyncDisplay({
        phase: "loading",
        status: "synchronizing",
        connectionState: "connecting",
        syncDiagnostics: { stage: "waiting-network", transport: "relay", fallbackCount: 0 },
      }),
    ).toMatchObject({
      category: "network",
      label: "Connecting via relay...",
    });

    expect(
      resolveThreadSyncDisplay({
        phase: "loading",
        status: "synchronizing",
        connectionState: "connected",
        syncDiagnostics: { stage: "fetching-ws-snapshot", transport: "relay", fallbackCount: 0 },
      }),
    ).toMatchObject({
      category: "data",
      label: "Fetching messages via relay...",
    });

    expect(
      resolveThreadSyncDisplay({
        phase: "loading",
        status: "synchronizing",
        connectionState: "connected",
        syncDiagnostics: { stage: "fetching-ws-snapshot", transport: "relay", fallbackCount: 1 },
      }),
    ).toMatchObject({
      category: "network",
      label: "Network slow, retrying...",
    });
  });
});
