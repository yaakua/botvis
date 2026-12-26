import { describe, expect, it, vi } from "vite-plus/test";
import type { Conversation, Schedule } from "@botvis/contracts";

import {
  resetSidebarViewModeForTest,
  setSidebarViewUnreadCounts,
} from "~/sidebarViewMode/sidebarViewMode";

import type { BotRosterItem } from "../api.ts";
import { buildBotvisCommandPaletteItems } from "./BotvisCommandPaletteItems.tsx";
import { registerClearTaskRunAlertsHandler } from "./taskRunReadStateStore.ts";

function makeBot(id: string, name: string, overrides: Partial<BotRosterItem> = {}): BotRosterItem {
  return {
    id,
    name,
    description: `${name} description`,
    avatar: null,
    customRoleLabel: null,
    systemPrompt: "",
    defaultProvider: null,
    defaultModel: null,
    managedProjectIds: [],
    status: "idle",
    activeTasksCount: 0,
    unreadTasksCount: 0,
    needsActionCount: 0,
    pendingApprovalsCount: 0,
    lastActivityAt: "2026-12-01T00:00:00.000Z",
    lastCompletedAt: null,
    lastReadAt: null,
    lastMessagePreview: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  } as BotRosterItem;
}

describe("buildBotvisCommandPaletteItems", () => {
  it("contributes bots, bot conversations, and Botvis pages with localized labels", async () => {
    const bots = [
      makeBot("bot-1", "Ops Bot", { customRoleLabel: "SRE" }),
      makeBot("bot-2", "Design Bot"),
    ];
    const conversations: Conversation[] = [
      {
        id: "conv-1",
        botId: "bot-1",
        title: "Investigate prod latency",
        scope: "bot",
        projectId: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-02T00:00:00.000Z",
      },
    ];

    const schedules: Schedule[] = [
      {
        id: "sched-1",
        name: "Daily Health Check",
        promptTemplate: "Check cluster health",
        cron: "0 9 * * *",
        timezone: "Asia/Shanghai",
        enabled: true,
        targetScope: "bot",
        targetProjectIds: [],
        botId: "bot-1",
        concurrencyPolicy: "skip",
        misfirePolicy: "skip",
        maxActiveOccurrences: 1,
        nextRunAt: null,
        lastRunAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-02T00:00:00.000Z",
      },
    ];

    const items = buildBotvisCommandPaletteItems(
      { locale: "zh-CN", environmentHttpBaseUrl: "http://127.0.0.1:3773" },
      { bots, conversations, schedules },
    );

    const botItems = items.filter((item) => item.groupId === "botvis:bots");
    expect(botItems).toHaveLength(2);
    expect(botItems[0]?.showInRoot).toBe(true);
    expect(botItems[0]?.groupLabel).toBe("AI 应用");

    const convItems = items.filter((item) => item.groupId === "botvis:conversations");
    expect(convItems).toHaveLength(1);
    expect(convItems[0]?.title).toBe("Investigate prod latency");
    expect(convItems[0]?.description).toBe("Ops Bot");

    const navigate = vi.fn(async () => {});
    await convItems[0]?.run({ navigate });
    expect(navigate).toHaveBeenCalledWith({ to: "/$", params: { _splat: "botvis" } });

    const scheduleItems = items.filter((item) => item.groupId === "botvis:schedules");
    expect(scheduleItems).toHaveLength(1);
    expect(scheduleItems[0]?.title).toBe("Daily Health Check");
    expect(scheduleItems[0]?.description).toBe("Ops Bot · 0 9 * * *");
    await scheduleItems[0]?.run({ navigate });
    expect(navigate).toHaveBeenCalledWith({ to: "/$", params: { _splat: "schedules" } });

    const featureItems = items.filter((item) => item.groupId === "botvis:features");
    expect(featureItems.some((item) => item.id === "botvis:action:new-bot")).toBe(true);
    expect(featureItems.some((item) => item.id === "botvis:page:schedules")).toBe(true);
    expect(featureItems.some((item) => item.id === "botvis:action:clear-tasks-alerts")).toBe(false);
  });

  it("shows a clear tasks alerts command when task runs are unread and invokes the handler", async () => {
    const clearSpy = vi.fn(() => 3);
    const unregister = registerClearTaskRunAlertsHandler(clearSpy);
    setSidebarViewUnreadCounts({
      bots: { pendingApproval: 0, running: 0, unread: 0 },
      projects: { pendingApproval: 0, running: 0, unread: 0 },
      tasks: { pendingApproval: 0, running: 0, unread: 3 },
    });
    try {
      const items = buildBotvisCommandPaletteItems(
        { locale: "zh-CN", environmentHttpBaseUrl: "http://127.0.0.1:3773" },
        { bots: [], conversations: [], schedules: [] },
      );
      const clearItem = items.find((item) => item.id === "botvis:action:clear-tasks-alerts");
      expect(clearItem?.title).toBe("一键清空任务视图提醒");
      expect(clearItem?.description).toBe("将 3 条未读任务执行记录标为已读");

      const navigate = vi.fn(async () => {});
      await clearItem?.run({ navigate });
      expect(clearSpy).toHaveBeenCalledTimes(1);
    } finally {
      unregister();
      resetSidebarViewModeForTest();
    }
  });
});
