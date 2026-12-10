import { ProviderDriverKind, ProviderThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { formatSessionIdPreview, resolveThreadNativeSession } from "./threadSessionId";

describe("resolveThreadNativeSession", () => {
  it("reads activeProviderNativeThreadRef from the thread shell with provider display names", () => {
    expect(
      resolveThreadNativeSession({
        activeProviderNativeThreadRef: {
          driver: ProviderDriverKind.make("codex"),
          nativeId: "019a1234-5678-7000-8000-abcdef123456",
          strength: "strong",
        },
      }),
    ).toEqual({
      id: "019a1234-5678-7000-8000-abcdef123456",
      driver: ProviderDriverKind.make("codex"),
      providerLabel: "Codex",
    });

    expect(
      resolveThreadNativeSession({
        activeProviderNativeThreadRef: {
          driver: ProviderDriverKind.make("antigravity"),
          nativeId: "1974de24-5f15-4083-a4f2-7a23af9c1d30",
          strength: "strong",
        },
      }),
    ).toEqual({
      id: "1974de24-5f15-4083-a4f2-7a23af9c1d30",
      driver: ProviderDriverKind.make("antigravity"),
      providerLabel: "Antigravity",
    });
  });

  it("falls back to loaded providerThreads when shell activeProviderNativeThreadRef is absent", () => {
    const providerThreadId = ProviderThreadId.make("provider-thread-1");
    expect(
      resolveThreadNativeSession(
        {
          activeProviderThreadId: providerThreadId,
          activeProviderNativeThreadRef: null,
        },
        [
          {
            id: providerThreadId,
            nativeThreadRef: {
              driver: ProviderDriverKind.make("claudeAgent"),
              nativeId: "claude-session-42",
              strength: "strong",
            },
          },
        ],
      ),
    ).toEqual({
      id: "claude-session-42",
      driver: ProviderDriverKind.make("claudeAgent"),
      providerLabel: "Claude",
    });
  });

  it("falls back to the latest root providerThread when activeProviderThreadId is null", () => {
    expect(
      resolveThreadNativeSession(
        {
          activeProviderThreadId: null,
          activeProviderNativeThreadRef: null,
        },
        [
          {
            id: ProviderThreadId.make("provider-thread-root"),
            ownerNodeId: null,
            nativeThreadRef: {
              driver: ProviderDriverKind.make("antigravity"),
              nativeId: "ag-root-session-99",
              strength: "strong",
            },
          },
          {
            id: ProviderThreadId.make("provider-thread-subagent"),
            ownerNodeId: "node-subagent-1" as never,
            nativeThreadRef: {
              driver: ProviderDriverKind.make("antigravity"),
              nativeId: "ag-subagent-session-should-ignore",
              strength: "strong",
            },
          },
        ],
      ),
    ).toEqual({
      id: "ag-root-session-99",
      driver: ProviderDriverKind.make("antigravity"),
      providerLabel: "Antigravity",
    });
  });

  it("returns null when no native session ID is assigned", () => {
    expect(resolveThreadNativeSession(null)).toBeNull();
    expect(
      resolveThreadNativeSession({
        activeProviderNativeThreadRef: {
          driver: ProviderDriverKind.make("codex"),
          nativeId: null,
          strength: "none",
        },
      }),
    ).toBeNull();
  });
});

describe("formatSessionIdPreview", () => {
  it("keeps short IDs intact and shortens long UUID-style session IDs", () => {
    expect(formatSessionIdPreview("short-id-123")).toBe("short-id-123");
    expect(formatSessionIdPreview("1974de24-5f15-4083-a4f2-7a23af9c1d30")).toBe("1974de24…9c1d30");
  });
});
