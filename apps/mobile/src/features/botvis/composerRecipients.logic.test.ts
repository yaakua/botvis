import { describe, expect, it } from "vite-plus/test";

import {
  buildMobileBotvisComposerRecipients,
  formatComposerRecipientMention,
  matchMobileComposerRecipients,
  parseMobileRecipientRerouteMessage,
  withoutBotvisInternalThreads,
} from "./composerRecipients.logic";
import type { BotRosterItem, ProjectInstance, Schedule } from "./types";

function makeBot(
  overrides: Partial<BotRosterItem> & Pick<BotRosterItem, "id" | "name">,
): BotRosterItem {
  return {
    enabled: true,
    unread: 0,
    needsAction: 0,
    approvals: 0,
    running: 0,
    waiting: 0,
    lastRunStatus: null,
    ...overrides,
  };
}

function makeProject(
  overrides: Partial<ProjectInstance> & Pick<ProjectInstance, "id" | "name" | "workspaceRoot">,
): ProjectInstance {
  return {
    rootGroupId: "rg-1",
    hostId: "host-1",
    realPath: overrides.workspaceRoot,
    gitCommonDir: null,
    remoteUrl: null,
    defaultBranch: "main",
    scanFingerprint: "fp",
    kind: "web",
    derivedTags: [],
    userTags: [],
    aliases: [],
    logoRef: null,
    userLogoRef: null,
    status: "active",
    lastSeenAt: null,
    ...overrides,
  };
}

function makeSchedule(
  overrides: Partial<Schedule> & Pick<Schedule, "id" | "name" | "botId">,
): Schedule {
  return {
    promptTemplate: "Check status",
    cron: "0 9 * * *",
    timezone: "Asia/Shanghai",
    enabled: true,
    targetScope: "bot",
    targetProjectIds: [],
    concurrencyPolicy: "skip",
    misfirePolicy: "skip",
    maxActiveOccurrences: 1,
    nextRunAt: null,
    lastRunAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    ...overrides,
  };
}

describe("buildMobileBotvisComposerRecipients", () => {
  const bots = [
    makeBot({ id: "bot-1", name: "Planner", avatar: "star:teal" }),
    makeBot({ id: "bot-2", name: "Reviewer", avatar: "brand:botvis" }),
    makeBot({ id: "bot-disabled", name: "DisabledBot", enabled: false }),
  ];

  const projects = [
    makeProject({
      id: "p-1",
      name: "yinziai-v3-web",
      workspaceRoot: "/work/yinziai-v3-web",
      aliases: ["yinzi"],
    }),
    makeProject({ id: "p-2", name: "botvis-core", workspaceRoot: "/work/botvis-core" }),
    makeProject({
      id: "p-internal",
      name: "Botvis Chat",
      workspaceRoot: "/home/.botvis/botvis-chat",
    }),
    makeProject({
      id: "p-ignored",
      name: "archived",
      workspaceRoot: "/work/archived",
      status: "ignored",
    }),
  ];

  const schedules = [
    makeSchedule({ id: "s-1", name: "Daily Check", botId: "bot-1", enabled: true }),
    makeSchedule({ id: "s-2", name: "Weekly Audit", botId: "bot-2", enabled: false }),
  ];

  it("builds Bot Mode recipients aligned with desktop (excludes self bot, marks unmanaged projects/schedules disabled)", () => {
    const recipients = buildMobileBotvisComposerRecipients({
      threadId: "botvis:conv:conv-1",
      currentBotId: "bot-1",
      bots,
      projects,
      workspaceProjects: [
        {
          workspaceRoot: "/work/yinziai-v3-web",
          faviconPath: "public/favicon.svg",
          projectIcon: { kind: "emoji", emoji: "🚀" },
        },
      ],
      managedProjectIds: new Set(["p-1"]),
      schedules,
      locale: "zh",
      now: Date.parse("2026-01-10T00:00:00.000Z"),
    });

    expect(
      recipients.map((r) => `${r.group}:${r.name}:${r.behavior}:${Boolean(r.disabled)}`),
    ).toEqual([
      "bot:Reviewer:inline-mention:false",
      "project:yinziai-v3-web:inline-mention:false",
      "project:botvis-core:inline-mention:true",
      "schedule:Daily Check:inline-mention:false",
      "schedule:Weekly Audit:inline-mention:true",
    ]);

    expect(recipients[0]?.botAvatar).toBe("brand:botvis");
    expect(recipients[1]?.projectWorkspaceRoot).toBe("/work/yinziai-v3-web");
    expect(recipients[1]?.projectFaviconPath).toBe("public/favicon.svg");
    expect(recipients[1]?.projectIcon).toEqual({ kind: "emoji", emoji: "🚀" });
    expect(recipients[2]?.projectWorkspaceRoot).toBe("/work/botvis-core");

    const unmanagedProject = recipients.find((r) => r.targetId === "p-2");
    expect(unmanagedProject?.disabledReason).toBe("当前项目不属于当前 Bot 管辖");

    const unmanagedSchedule = recipients.find((r) => r.targetId === "s-2");
    expect(unmanagedSchedule?.disabledReason).toBe("当前定时任务不属于当前 Bot 管辖");
  });

  it("builds Project Mode recipients aligned with desktop (bots inline-mention, other projects reroute, no schedules)", () => {
    const recipients = buildMobileBotvisComposerRecipients({
      threadId: "thread-123",
      currentProjectId: "p-2",
      currentProjectWorkspaceRoot: "/work/botvis-core",
      bots,
      projects,
      schedules,
      locale: "zh",
      now: Date.parse("2026-01-10T00:00:00.000Z"),
    });

    expect(recipients.map((r) => `${r.group}:${r.name}:${r.behavior}`)).toEqual([
      "bot:Planner:inline-mention",
      "bot:Reviewer:inline-mention",
      "project:yinziai-v3-web:reroute",
    ]);
    expect(recipients[2]?.description).toContain("跨项目派发任务");
  });
});

describe("matchMobileComposerRecipients", () => {
  it("ranks prefix > word boundary > substring > searchTerms and enforces per-group quota", () => {
    const recipients = [
      ...Array.from({ length: 8 }, (_, idx) => ({
        id: `botvis-project:p-${idx}`,
        targetId: `p-${idx}`,
        name: `proj-${idx}`,
        description: `/work/proj-${idx}`,
        group: "project" as const,
        behavior: "inline-mention" as const,
      })),
      {
        id: "botvis-bot:b-1",
        targetId: "b-1",
        name: "AlphaBot",
        description: "desc",
        group: "bot" as const,
        behavior: "inline-mention" as const,
      },
    ];

    const matchedAll = matchMobileComposerRecipients(recipients, "");
    expect(matchedAll.filter((item) => item.group === "project")).toHaveLength(6);
    expect(matchedAll.filter((item) => item.group === "bot")).toHaveLength(1);
  });

  it("matches by project alias searchTerm", () => {
    const recipients = buildMobileBotvisComposerRecipients({
      threadId: "botvis:conv:conv-1",
      currentBotId: "bot-1",
      bots: [],
      projects: [
        makeProject({
          id: "p-1",
          name: "Audio Studio",
          workspaceRoot: "/work/yinziai-v3-web",
          aliases: ["yinziai"],
        }),
      ],
      schedules: [],
      locale: "zh",
    });

    const matched = matchMobileComposerRecipients(recipients, "yinziai");
    expect(matched.map((item) => item.name)).toEqual(["Audio Studio"]);
  });
});

describe("withoutBotvisInternalThreads", () => {
  it("filters out botvis:* threads in the active environment only", () => {
    const shells = [
      { environmentId: "env-1", id: "botvis:conv:c-1" },
      { environmentId: "env-1", id: "botvis:task:t-1" },
      { environmentId: "env-1", id: "thread-normal" },
      { environmentId: "env-2", id: "botvis:conv:c-other" },
    ];
    expect(withoutBotvisInternalThreads(shells, "env-1").map((s) => s.id)).toEqual([
      "thread-normal",
      "botvis:conv:c-other",
    ]);
  });
});

describe("formatComposerRecipientMention & parseMobileRecipientRerouteMessage", () => {
  it("quotes names with spaces and parses opening reroute mentions", () => {
    expect(formatComposerRecipientMention("yinziai-v3-web")).toBe("@yinziai-v3-web ");
    expect(formatComposerRecipientMention("My Project")).toBe('@"My Project" ');

    const recipients = buildMobileBotvisComposerRecipients({
      threadId: "thread-1",
      currentProjectId: "p-self",
      bots: [makeBot({ id: "b-1", name: "Planner" })],
      projects: [
        makeProject({ id: "p-1", name: "yinziai-v3-web", workspaceRoot: "/work/yinziai-v3-web" }),
        makeProject({ id: "p-2", name: "My Project", workspaceRoot: "/work/my-project" }),
      ],
      locale: "en",
    });

    expect(parseMobileRecipientRerouteMessage("@yinziai-v3-web fix build", recipients)).toEqual({
      recipient: expect.objectContaining({ targetId: "p-1", name: "yinziai-v3-web" }),
      text: "fix build",
    });
    expect(parseMobileRecipientRerouteMessage('@"My Project", check CI', recipients)).toEqual({
      recipient: expect.objectContaining({ targetId: "p-2", name: "My Project" }),
      text: "check CI",
    });
    // Inline-mention bot is not rerouted
    expect(parseMobileRecipientRerouteMessage("@Planner review this", recipients)).toBeNull();
  });
});
