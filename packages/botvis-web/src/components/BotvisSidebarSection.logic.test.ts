import { describe, expect, it } from "vite-plus/test";

import type { BotRosterItem } from "../api.ts";
import {
  isBotCompletionUnread,
  resolveBotCharacterState,
  resolveBotSidebarPreview,
  resolveBotSidebarStatus,
  sortBotsByRecentActivity,
} from "./BotvisSidebarSection.logic.ts";

const zh = (_en: string, text: string) => text;

function makeBot(overrides: Partial<BotRosterItem> & { id: string; name: string }): BotRosterItem {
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

describe("BotvisSidebarSection.logic", () => {
  it("maps running, waiting, attention, and idle to character states", () => {
    expect(resolveBotCharacterState({ running: 1, waiting: 2, approvals: 1, needsAction: 1 })).toBe(
      "working",
    );
    expect(resolveBotCharacterState({ running: 0, waiting: 1, approvals: 1, needsAction: 0 })).toBe(
      "waiting",
    );
    expect(resolveBotCharacterState({ running: 0, waiting: 0, approvals: 1, needsAction: 0 })).toBe(
      "attention",
    );
    expect(resolveBotCharacterState({ running: 0, waiting: 0, approvals: 0, needsAction: 0 })).toBe(
      "idle",
    );
  });

  it("formats compact and full labels for running and waiting sessions", () => {
    const running = resolveBotSidebarStatus(
      { running: 2, waiting: 1, approvals: 0, needsAction: 0 },
      zh,
    );
    expect(running.kind).toBe("running");
    expect(running.compactLabel).toBe("2 处理中");
    expect(running.fullLabel).toBe("2 处理中 · 1 等待中");

    const waiting = resolveBotSidebarStatus(
      { running: 0, waiting: 1, approvals: 0, needsAction: 0 },
      zh,
    );
    expect(waiting.kind).toBe("waiting");
    expect(waiting.compactLabel).toBe("等待中");
    expect(waiting.fullLabel).toBe("会话等待中");
  });

  it("prefers lastMessagePreview and cleans markdown bullets on description fallback", () => {
    expect(
      resolveBotSidebarPreview(
        {
          lastMessagePreview: "已完成 12 个站点健康检查，全部 200 OK",
          description: "- 日常巡检与状态监控：定时巡检站点可用性",
          customRoleLabel: "运维",
        },
        "已就绪",
      ),
    ).toBe("已完成 12 个站点健康检查，全部 200 OK");

    expect(
      resolveBotSidebarPreview(
        {
          lastMessagePreview: null,
          description: "- 日常巡检与状态监控：定时巡检站点可用性",
          customRoleLabel: "运维",
        },
        "已就绪",
      ),
    ).toBe("日常巡检与状态监控：定时巡检站点可用性");
  });

  it("prioritizes running, waiting, and unread bots ahead of idle bots by recent activity", () => {
    const sorted = sortBotsByRecentActivity([
      makeBot({ id: "idle-new", name: "Idle", lastMessageAt: "2026-12-05T10:00:00Z" }),
      makeBot({
        id: "unread-old",
        name: "Unread",
        lastMessageAt: "2026-12-05T08:30:00Z",
        lastCompletedAt: "2026-12-05T08:30:00Z",
        hasUnreadCompletion: true,
      }),
      makeBot({ id: "wait-old", name: "Wait", waiting: 1, lastMessageAt: "2026-12-05T08:00:00Z" }),
      makeBot({ id: "run-old", name: "Run", running: 1, lastMessageAt: "2026-12-05T07:00:00Z" }),
    ]);
    expect(sorted.map((b) => b.id)).toEqual(["run-old", "wait-old", "unread-old", "idle-new"]);
  });

  it("evaluates isBotCompletionUnread and unread sidebar status respecting optimistic overrides", () => {
    const baseBot = makeBot({
      id: "bot-unread",
      name: "Unread Bot",
      lastCompletedAt: "2026-12-07T08:00:00.000Z",
      lastReadAt: null,
      hasUnreadCompletion: true,
    });

    expect(isBotCompletionUnread(baseBot)).toBe(true);
    expect(
      isBotCompletionUnread(baseBot, {
        mode: "read",
        readAt: "2026-12-07T08:05:00.000Z",
      }),
    ).toBe(false);

    // Newer completion after local optimistic read becomes unread again.
    expect(
      isBotCompletionUnread(
        {
          ...baseBot,
          lastCompletedAt: "2026-12-07T08:10:00.000Z",
        },
        {
          mode: "read",
          readAt: "2026-12-07T08:05:00.000Z",
        },
      ),
    ).toBe(true);

    // Optimistic mark-unread shows unread when server has not caught up yet.
    expect(
      isBotCompletionUnread(
        {
          ...baseBot,
          lastReadAt: "2026-12-07T08:01:00.000Z",
          hasUnreadCompletion: false,
        },
        {
          mode: "unread",
          targetCompletedAt: "2026-12-07T08:00:00.000Z",
        },
      ),
    ).toBe(true);

    // Running or waiting bots do not downgrade into unread status.
    expect(isBotCompletionUnread({ ...baseBot, running: 1 })).toBe(false);

    const unreadSummary = resolveBotSidebarStatus(baseBot, zh, { isUnread: true });
    expect(unreadSummary.kind).toBe("unread");
    expect(unreadSummary.compactLabel).toBe("未读");
    expect(unreadSummary.fullLabel).toBe("有新的已完成结果");

    const attentionOverUnread = resolveBotSidebarStatus({ ...baseBot, approvals: 1 }, zh, {
      isUnread: true,
    });
    expect(attentionOverUnread.kind).toBe("attention");
  });
});
