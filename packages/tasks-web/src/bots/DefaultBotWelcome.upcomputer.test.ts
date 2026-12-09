import {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type DiscoveredLocalProviderAccount,
  type ManagedPolicySummary,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  DEFAULT_BOT_ID,
  DEFAULT_BOT_NAME,
  DEFAULT_BOT_THREAD_ID,
  TaskAgentId,
  type Bot,
} from "@t3tools/tasks-contracts/v1";
import { describe, expect, it } from "vite-plus/test";

import {
  countDefaultBotWorkspaceProjects,
  filterImportableLocalAccounts,
  resolveDefaultBotForThread,
  selectQuickSetupProviders,
  summarizeDefaultBotProviders,
} from "./DefaultBotWelcome.logic.ts";

const envHere = EnvironmentId.make("env-here");
const envThere = EnvironmentId.make("env-there");

function makeProvider(driver: string, overrides: Partial<ServerProvider> = {}): ServerProvider {
  const driverKind = ProviderDriverKind.make(driver);
  const instanceId = ProviderInstanceId.make(driver);
  return {
    instanceId,
    driver: driverKind,
    displayName: driver,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

function makeBot(id: string, threadId: ThreadId, isDefault?: boolean): Bot {
  const projectId = ProjectId.make("project-scratch");
  return {
    agent: {
      id: TaskAgentId.make(id),
      projectId,
      name: id === DEFAULT_BOT_ID ? DEFAULT_BOT_NAME : id,
      enabled: true,
      startStatuses: ["todo"],
      startRunStatuses: [],
      startTags: [`bot:${id}`],
      config: {
        role: "Assistant",
        instructions: "Help the user.",
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-4-6",
        },
      },
      createdAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
      updatedAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
      archivedAt: null,
    },
    ...(isDefault === undefined ? {} : { isDefault }),
    threadId,
    projectId,
    allowedProjectIds: [projectId],
  };
}

const baseSettings: ServerSettings = {
  providerInstances: {},
  projectSettingsOverrides: {},
} as unknown as ServerSettings;

describe("resolveDefaultBotForThread", () => {
  const defaultBot = makeBot(DEFAULT_BOT_ID, DEFAULT_BOT_THREAD_ID, true);
  const customBot = makeBot("bot:reviewer", ThreadId.make("bot-chat:reviewer"));

  it("matches the default bot when bots are loaded", () => {
    expect(
      resolveDefaultBotForThread(DEFAULT_BOT_THREAD_ID, [customBot, defaultBot], true),
    ).toEqual({
      isDefault: true,
      bot: defaultBot,
    });
  });

  it("recognizes DEFAULT_BOT_THREAD_ID before the bot list finishes loading", () => {
    expect(resolveDefaultBotForThread(DEFAULT_BOT_THREAD_ID, [], false)).toEqual({
      isDefault: true,
      bot: null,
    });
  });

  it("returns false for non-default bots and regular threads", () => {
    expect(
      resolveDefaultBotForThread(ThreadId.make("bot-chat:reviewer"), [customBot, defaultBot], true),
    ).toEqual({
      isDefault: false,
      bot: null,
    });
    expect(resolveDefaultBotForThread(ThreadId.make("thread-plain"), [defaultBot], true)).toEqual({
      isDefault: false,
      bot: null,
    });
  });
});

describe("summarizeDefaultBotProviders", () => {
  it("reports cold-start and checking while providers are not loaded yet", () => {
    const summary = summarizeDefaultBotProviders(undefined, baseSettings);
    expect(summary.mode).toBe("cold-start");
    expect(summary.checking).toBe(true);
    expect(summary.readyCount).toBe(0);
  });

  it("stays in cold-start when only replay is ready alongside unconfigured real providers", () => {
    const summary = summarizeDefaultBotProviders(
      [
        makeProvider("replay", { status: "ready" }),
        makeProvider("claudeAgent", {
          installed: false,
          status: "error",
          auth: { status: "unauthenticated" },
        }),
        makeProvider("codex", {
          installed: true,
          status: "warning",
          auth: { status: "unauthenticated" },
        }),
      ],
      baseSettings,
    );
    expect(summary.mode).toBe("cold-start");
    expect(summary.checking).toBe(false);
    expect(summary.readyCount).toBe(0);
  });

  it("allows replay when it is the only provider in dev", () => {
    const summary = summarizeDefaultBotProviders(
      [makeProvider("replay", { status: "ready" })],
      baseSettings,
    );
    expect(summary.mode).toBe("ready");
    expect(summary.readyCount).toBe(1);
    expect(summary.readyRealCount).toBe(0);
  });

  it("switches to ready once at least one real provider is ready and ignores disallowed drivers", () => {
    const policy = {
      organization: "Acme",
      limits: {
        providers: {
          allowedDrivers: [ProviderDriverKind.make("codex")],
        },
      },
    } as unknown as ManagedPolicySummary;
    const blockedOnly = summarizeDefaultBotProviders(
      [makeProvider("claudeAgent", { status: "ready" })],
      baseSettings,
      policy,
    );
    expect(blockedOnly.mode).toBe("cold-start");

    const allowedReady = summarizeDefaultBotProviders(
      [
        makeProvider("claudeAgent", { status: "ready" }),
        makeProvider("codex", { status: "ready" }),
      ],
      baseSettings,
      policy,
    );
    expect(allowedReady.mode).toBe("ready");
    expect(allowedReady.readyCount).toBe(1);
    expect(allowedReady.readyRealCount).toBe(1);
  });
});

describe("selectQuickSetupProviders", () => {
  it("orders primary agents and picks install, signIn, turnOn, and settings actions", () => {
    const cards = selectQuickSetupProviders({
      providers: [
        makeProvider("replay"),
        makeProvider("cursor", {
          installed: false,
          status: "error",
          auth: { status: "unauthenticated" },
        }),
        makeProvider("codex", {
          installed: true,
          status: "warning",
          auth: { status: "unauthenticated" },
        }),
        makeProvider("claudeAgent", {
          installed: false,
          status: "error",
          auth: { status: "unauthenticated" },
        }),
        makeProvider("opencode", {
          enabled: false,
          status: "disabled",
        }),
      ],
      settings: {
        ...baseSettings,
        providerInstances: {
          [ProviderInstanceId.make("cursor")]: {
            driver: ProviderDriverKind.make("cursor"),
            enabled: true,
          },
        },
      } as unknown as ServerSettings,
      platformOs: "darwin",
    });

    expect(cards.map((card) => card.provider.driver)).toEqual([
      "claudeAgent",
      "codex",
      "opencode",
      "cursor",
    ]);
    expect(cards[0]).toMatchObject({
      actionKind: "install",
      terminalCommand: "curl -fsSL https://downloads.botvis.dev/cli/claude/install.sh | bash",
    });
    expect(cards[1]).toMatchObject({
      actionKind: "signIn",
      terminalCommand: "codex login",
    });
    expect(cards[2]).toMatchObject({
      actionKind: "turnOn",
      terminalCommand: null,
    });
    expect(cards[3]).toMatchObject({
      actionKind: "settings",
      terminalCommand: null,
    });
  });
});

describe("countDefaultBotWorkspaceProjects", () => {
  it("counts active projects on the environment while excluding archived and scratch workspaces", () => {
    const count = countDefaultBotWorkspaceProjects(
      [
        { environmentId: envHere, workspaceRoot: "/Users/dev/app-a", archivedAt: null },
        { environmentId: envHere, workspaceRoot: "/Users/dev/app-b", archivedAt: null },
        {
          environmentId: envHere,
          workspaceRoot: "/Users/dev/archived",
          archivedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          environmentId: envHere,
          workspaceRoot: "/Users/dev/.upcomputer/scratch",
          archivedAt: null,
        },
        { environmentId: envThere, workspaceRoot: "/Users/dev/other-env", archivedAt: null },
      ],
      envHere,
      "/Users/dev/.upcomputer/scratch",
    );
    expect(count).toBe(2);
  });
});

describe("filterImportableLocalAccounts", () => {
  const account = (
    overrides: Partial<DiscoveredLocalProviderAccount>,
  ): DiscoveredLocalProviderAccount =>
    ({
      driver: ProviderDriverKind.make("claudeAgent"),
      homePath: "/Users/dev/.claude",
      displayPath: "~/.claude",
      suggestedInstanceId: ProviderInstanceId.make("claudeAgent"),
      suggestedLabel: "Claude Code",
      alreadyConfigured: false,
      instanceConfig: { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
      ...overrides,
    }) as DiscoveredLocalProviderAccount;

  it("excludes configured accounts and deduplicates repeated email logins per driver", () => {
    const filtered = filterImportableLocalAccounts([
      account({ alreadyConfigured: true, homePath: "/configured" }),
      account({ accountEmail: "User@Example.com", homePath: "/first" }),
      account({ accountEmail: "user@example.com", homePath: "/duplicate" }),
      account({
        driver: ProviderDriverKind.make("codex"),
        accountEmail: "user@example.com",
        homePath: "/codex-home",
      }),
    ]);
    expect(filtered.map((entry) => entry.homePath)).toEqual(["/first", "/codex-home"]);
  });
});
