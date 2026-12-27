import { describe, expect, it } from "@effect/vitest";

import {
  formatThreadSyncDiagnostic,
  isThreadFeedWaitingForContent,
  projectThreadContentPresentation,
  stepThreadFeedLoadingDelay,
  THREAD_FEED_LOADING_SHOW_DELAY_MS,
  threadFeedLoadingDeadline,
  threadSyncStatusLabel,
} from "./threadContentPresentation";

describe("thread content presentation", () => {
  it("renders cached detail while its environment reconnects", () => {
    expect(
      projectThreadContentPresentation({
        hasDetail: true,
        detailError: null,
        detailDeleted: false,
        connectionState: "reconnecting",
      }),
    ).toEqual({ kind: "ready" });
  });

  it("explains uncached detail while disconnected instead of loading forever", () => {
    expect(
      projectThreadContentPresentation({
        hasDetail: false,
        detailError: null,
        detailDeleted: false,
        connectionState: "error",
      }),
    ).toEqual({
      kind: "unavailable",
      title: "Messages not cached",
      detail: "Reconnect this environment to load the conversation.",
    });
  });

  it("waits for content while an empty thread is loading or a populated list is settling", () => {
    const base = {
      presentationKind: "loading" as const,
      presentedFeedLength: 0,
      hasWorktreeSetup: false,
      hasActiveWork: false,
      settling: false,
    };

    expect(isThreadFeedWaitingForContent(base)).toBe(true);
    expect(isThreadFeedWaitingForContent({ ...base, presentedFeedLength: 1 })).toBe(false);
    expect(isThreadFeedWaitingForContent({ ...base, hasWorktreeSetup: true })).toBe(false);
    expect(isThreadFeedWaitingForContent({ ...base, hasActiveWork: true })).toBe(false);
    expect(isThreadFeedWaitingForContent({ ...base, presentationKind: "ready" })).toBe(false);
    expect(
      isThreadFeedWaitingForContent({
        ...base,
        presentationKind: "ready",
        presentedFeedLength: 4,
        settling: true,
      }),
    ).toBe(true);
    expect(
      isThreadFeedWaitingForContent({
        ...base,
        presentationKind: "ready",
        presentedFeedLength: 4,
        settling: false,
      }),
    ).toBe(false);
    expect(isThreadFeedWaitingForContent({ ...base, presentationKind: "unavailable" })).toBe(false);
  });

  it("delays showing the loading overlay, bridges loading into settling, and clears immediately when ready", () => {
    const started = stepThreadFeedLoadingDelay(
      null,
      { key: "env-1:thread-1", waiting: true },
      () => 1_000,
    );
    expect(threadFeedLoadingDeadline(started)).toBe(1_000 + THREAD_FEED_LOADING_SHOW_DELAY_MS);

    // Staying in waiting (e.g. transitioning from detail fetch into list settling) keeps the same start time.
    const bridged = stepThreadFeedLoadingDelay(
      started,
      { key: "env-1:thread-1", waiting: true },
      () => 2_500,
    );
    expect(bridged).toBe(started);
    expect(threadFeedLoadingDeadline(bridged)).toBe(1_000 + THREAD_FEED_LOADING_SHOW_DELAY_MS);

    // Finishing clears immediately with no hold delay.
    const cleared = stepThreadFeedLoadingDelay(
      bridged,
      { key: "env-1:thread-1", waiting: false },
      () => 2_600,
    );
    expect(threadFeedLoadingDeadline(cleared)).toBeNull();

    // Switching threads resets the delay clock so a fast cached thread does not flash.
    const switched = stepThreadFeedLoadingDelay(
      started,
      { key: "env-1:thread-2", waiting: true },
      () => 3_000,
    );
    expect(threadFeedLoadingDeadline(switched)).toBe(3_000 + THREAD_FEED_LOADING_SHOW_DELAY_MS);
  });

  it("formats distinct network, data loading, and local rendering diagnostics", () => {
    expect(
      formatThreadSyncDiagnostic({
        status: "synchronizing",
        hasDetail: false,
        connectionState: "reconnecting",
        syncDiagnostics: { stage: "waiting-network", transport: "relay", fallbackCount: 0 },
      }),
    ).toMatchObject({
      category: "network",
      reason: "reconnecting-relay",
      label: "Reconnecting relay…",
    });

    expect(
      formatThreadSyncDiagnostic({
        status: "synchronizing",
        hasDetail: false,
        connectionState: "connected",
        syncDiagnostics: { stage: "fetching-ws-snapshot", transport: "relay", fallbackCount: 0 },
      }),
    ).toMatchObject({
      category: "data",
      reason: "fetching-relay",
      label: "Fetching messages via relay…",
    });

    expect(
      formatThreadSyncDiagnostic({
        status: "synchronizing",
        hasDetail: true,
        connectionState: "connected",
        rendering: true,
      }),
    ).toMatchObject({
      category: "rendering",
      reason: "rendering-messages",
      label: "Rendering messages…",
    });

    expect(
      threadSyncStatusLabel("synchronizing", "ready", undefined, {
        connectionState: "connected",
        syncDiagnostics: { stage: "syncing-events", transport: "relay", fallbackCount: 0 },
      }),
    ).toBe("Syncing via relay…");
  });
});
