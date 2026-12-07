import { describe, expect, it } from "vite-plus/test";
import type { Conversation, ProjectInstance } from "@botvis/contracts";

import type { BotRosterItem } from "./api.ts";
import {
  extractConversationIdFromHostThreadId,
  filterHostScheduledTasksForBot,
  formatHostScheduleSummary,
  resolveHostScheduledTaskAssociation,
  type HostScheduledTaskLike,
} from "./scheduledTasksAdapter.ts";

function makeHostTask(overrides: Partial<HostScheduledTaskLike> = {}): HostScheduledTaskLike {
  return {
    id: "st-1",
    title: "Daily YouTube Audit",
    prompt: "Check YouTube channel analytics",
    enabled: true,
    schedule: { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
    projectId: "host-proj-1",
    threadId: null,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
    nextRunAt: "2026-12-07T01:00:00.000Z",
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
    ...overrides,
  };
}

const sampleBot: BotRosterItem = {
  id: "bot-yt",
  name: "YouTube与内容推广运营",
  role: "domain",
  description: "",
  instructions: "",
  avatar: null,
  projectScope: { mode: "explicit", projectIds: ["bv-proj-1"] },
  unread: 0,
  needsAction: 0,
  running: 0,
  approvals: 0,
  waiting: 0,
  lastRunStatus: null,
  enabled: true,
  createdAt: "2026-12-06T00:00:00.000Z",
  updatedAt: "2026-12-06T00:00:00.000Z",
};

const sampleProject: ProjectInstance = {
  id: "bv-proj-1",
  rootGroupId: "rg-1",
  hostId: "host-local",
  name: "youtube-ops",
  realPath: "/Users/dev/youtube-ops",
  workspaceRoot: "/Users/dev/youtube-ops",
  gitCommonDir: null,
  remoteUrl: null,
  defaultBranch: "main",
  scanFingerprint: "fp-1",
  kind: "web",
  derivedTags: ["youtube"],
  userTags: [],
  aliases: [],
  status: "active",
  healthStatus: "healthy",
  logoRef: null,
  userLogoRef: null,
  lastSeenAt: "2026-12-06T00:00:00.000Z",
  createdAt: "2026-12-06T00:00:00.000Z",
  updatedAt: "2026-12-06T00:00:00.000Z",
};

const sampleConversation: Conversation = {
  id: "conv-yt-1",
  botId: "bot-yt",
  title: "YouTube Ops",
  scope: "portfolio",
  projectId: null,
  createdAt: "2026-12-06T00:00:00.000Z",
  updatedAt: "2026-12-06T00:00:00.000Z",
};

describe("scheduledTasksAdapter", () => {
  it("formats host schedule variants in zh and en", () => {
    expect(formatHostScheduleSummary({ type: "interval", everyMs: 30 * 60_000 }, "zh")).toBe(
      "每 30 分钟",
    );
    expect(formatHostScheduleSummary({ type: "interval", everyMs: 2 * 3_600_000 }, "en")).toBe(
      "Every 2h",
    );
    expect(
      formatHostScheduleSummary(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
        "zh",
      ),
    ).toBe("工作日 09:00");
    expect(formatHostScheduleSummary({ type: "fixed_time", timeOfDay: "18:30" }, "zh")).toBe(
      "每天 18:30",
    );
    expect(formatHostScheduleSummary({ type: "webhook" }, "en")).toBe("Webhook");
  });

  it("extracts conversation id from botvis threadId with or without suffix", () => {
    expect(extractConversationIdFromHostThreadId("botvis:conv:conv-yt-1")).toBe("conv-yt-1");
    expect(extractConversationIdFromHostThreadId("botvis:conv:conv-yt-1:2")).toBe("conv-yt-1");
    expect(extractConversationIdFromHostThreadId("thread-plain")).toBeNull();
  });

  it("matches host scheduled tasks to a bot via threadId or managed project cwd", () => {
    const byThread = makeHostTask({
      id: "st-thread",
      threadId: "botvis:conv:conv-yt-1",
      projectId: "unrelated-proj",
    });
    const byProjectCwd = makeHostTask({
      id: "st-cwd",
      threadId: null,
      projectId: "host-proj-1",
    });
    const unrelated = makeHostTask({
      id: "st-other",
      threadId: null,
      projectId: "host-proj-other",
    });

    const filtered = filterHostScheduledTasksForBot([byThread, byProjectCwd, unrelated], {
      bot: sampleBot,
      conversations: [sampleConversation],
      hostProjects: [
        { id: "host-proj-1", title: "youtube-ops", workspaceRoot: "/Users/dev/youtube-ops/" },
        { id: "host-proj-other", title: "other", workspaceRoot: "/Users/dev/other" },
      ],
      botvisProjects: [sampleProject],
    });
    expect(filtered.map((t) => t.id)).toEqual(["st-thread", "st-cwd"]);

    const resolved = resolveHostScheduledTaskAssociation(byThread, {
      bots: [sampleBot],
      conversations: [sampleConversation],
      hostProjects: [
        { id: "host-proj-1", title: "youtube-ops", workspaceRoot: "/Users/dev/youtube-ops" },
      ],
      botvisProjects: [sampleProject],
    });
    expect(resolved.botId).toBe("bot-yt");
    expect(resolved.botName).toBe("YouTube与内容推广运营");
  });
});
