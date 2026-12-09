import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";

import { analyzeAgentReadiness, shouldPromptAgentSetup } from "./usableAgents.logic";

function makeProvider(
  driver: string,
  instanceId: string,
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  const kind = ProviderDriverKind.make(driver);
  return {
    driver: kind,
    instanceId: ProviderInstanceId.make(instanceId),
    enabled: true,
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unknown" },
    checkedAt: "2026-12-09T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

const settingsWithLocalCodex = {
  ...DEFAULT_SERVER_SETTINGS,
  providerInstances: {
    [ProviderInstanceId.make("codex_fourth")]: {
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
    },
  },
};

describe("analyzeAgentReadiness", () => {
  it("flags zero usable agents when Claude is installed but signed out and Codex CLI is missing", () => {
    const summary = analyzeAgentReadiness({
      providers: [
        makeProvider("claudeAgent", "claudeAgent", {
          installed: true,
          version: "2.1.0",
          status: "error",
          auth: { status: "unauthenticated" },
        }),
        makeProvider("codex", "codex_fourth", {
          installed: false,
          status: "error",
          auth: { status: "unknown" },
        }),
      ],
      settings: settingsWithLocalCodex,
    });

    expect(summary.hasUsableAgent).toBe(false);
    expect(summary.checking).toBe(false);
    expect(summary.needsSignIn.map((p) => p.instanceId)).toEqual(["claudeAgent"]);
    expect(summary.missingCli.map((p) => p.instanceId)).toEqual(["codex_fourth"]);
  });

  it("reports usable as soon as any real enabled provider is ready", () => {
    const summary = analyzeAgentReadiness({
      providers: [
        makeProvider("claudeAgent", "claudeAgent", {
          installed: true,
          version: "2.1.0",
          status: "error",
          auth: { status: "unauthenticated" },
        }),
        makeProvider("codex", "codex_fourth", {
          installed: true,
          version: "0.166.0",
          status: "ready",
          auth: { status: "authenticated", email: "user@example.com" },
        }),
      ],
      settings: settingsWithLocalCodex,
    });

    expect(summary.hasUsableAgent).toBe(true);
    expect(summary.readyCount).toBe(1);
    expect(summary.checking).toBe(false);
  });

  it("treats pending providers as checking when no agent is ready yet", () => {
    const summary = analyzeAgentReadiness({
      providers: [
        makeProvider("codex", "codex", {
          statusPending: true,
          status: "warning",
        }),
      ],
      settings: DEFAULT_SERVER_SETTINGS,
    });

    expect(summary.hasUsableAgent).toBe(false);
    expect(summary.checking).toBe(true);
  });
});

describe("shouldPromptAgentSetup", () => {
  it("prompts on launch once checks settle with zero usable agents, and stays suppressed on provider settings", () => {
    const base = {
      enabled: true,
      hostedStatic: false,
      pathname: "/",
      providersLoaded: true,
      checking: false,
      waitOver: false,
      hasUsableAgent: false,
      dismissedForSession: false,
      blockingOverlayOpen: false,
    };

    expect(shouldPromptAgentSetup(base)).toBe(true);
    expect(shouldPromptAgentSetup({ ...base, checking: true, waitOver: false })).toBe(false);
    expect(shouldPromptAgentSetup({ ...base, checking: true, waitOver: true })).toBe(true);
    expect(shouldPromptAgentSetup({ ...base, hasUsableAgent: true })).toBe(false);
    expect(shouldPromptAgentSetup({ ...base, dismissedForSession: true })).toBe(false);
    expect(shouldPromptAgentSetup({ ...base, pathname: "/settings/providers" })).toBe(false);
    expect(shouldPromptAgentSetup({ ...base, pathname: "/welcome" })).toBe(false);
    expect(shouldPromptAgentSetup({ ...base, blockingOverlayOpen: true })).toBe(false);
  });
});
