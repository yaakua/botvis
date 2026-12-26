import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildBotConversationsSummary,
  classifyBotConversation,
  mergeBotvisConversations,
  resolveActiveBotForThread,
  resolveBotConversationMetaTag,
  resolveBotConversationPreview,
  resolveBotConversationStatusTone,
  resolveBotConversationTitlePresentation,
} from "./botConversations.logic";
import type { BotProfile, BotRosterItem, Conversation } from "./types";

const ENV_ID = "env-1" as EnvironmentId;
const NOW = "2026-12-09T12:00:00.000Z";
const t = (en: string, _zh: string) => en;

function makeConversation(id: string, overrides: Partial<Conversation> = {}): Conversation {
  return {
    id,
    botId: "bot-1",
    title: `Conv ${id}`,
    scope: "bot",
    projectId: null,
    createdAt: "2026-12-09T09:00:00.000Z",
    updatedAt: "2026-12-09T10:00:00.000Z",
    ...overrides,
  };
}

function makeBotThread(
  conversationId: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    id: `botvis:conv:${conversationId}` as EnvironmentThreadShell["id"],
    environmentId: ENV_ID,
    projectId: "proj-botvis-chat" as EnvironmentThreadShell["projectId"],
    title: `Conv ${conversationId}`,
    branch: null,
    createdAt: "2026-12-09T09:00:00.000Z",
    updatedAt: "2026-12-09T10:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    pinnedAt: null,
    activeOrderKey: null,
    settledAt: null,
    settledOverride: null,
    unsettledAt: null,
    snoozedAt: null,
    snoozedUntil: null,
    wokeAt: null,
    lastVisitedAt: "2026-12-09T11:00:00.000Z",
    interactionMode: "default",
    providerInstanceId: "codex-default" as EnvironmentThreadShell["providerInstanceId"],
    providerInstanceHistory: [],
    modelSelection: null,
    runtime: null,
    latestRun: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    hasActionableProposedPlan: false,
    blockedOnThreadWait: false,
    latestUserAuthoredMessageAt: null,
    linkedProjectIds: [],
    lineage: {
      parentThreadId: null,
      rootThreadId: null,
      relationshipToParent: null,
      sideChat: false,
    },
    source: {
      latestVisibleMessage: null,
    },
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

describe("botConversations.logic", () => {
  it("sorts Bot conversations by priority (running -> abnormal -> unread -> idle) and computes counts", () => {
    const convIdleNew = makeConversation("idle-new", { updatedAt: "2026-12-09T11:55:00.000Z" });
    const convRunning = makeConversation("running", { updatedAt: "2026-12-09T10:00:00.000Z" });
    const convApproval = makeConversation("approval", { updatedAt: "2026-12-09T10:05:00.000Z" });
    const convUnread = makeConversation("unread", { updatedAt: "2026-12-09T10:10:00.000Z" });
    const convNoThread = makeConversation("no-thread", { updatedAt: "2026-12-09T11:59:00.000Z" });

    const threads = [
      makeBotThread("idle-new", { updatedAt: "2026-12-09T11:55:00.000Z" }),
      makeBotThread("running", {
        runtime: {
          status: "running",
          activeRunId: "run-1",
          providerInstanceId: "codex-default",
          providerName: "codex",
          lastError: null,
          updatedAt: NOW,
        } as EnvironmentThreadShell["runtime"],
      }),
      makeBotThread("approval", {
        hasPendingApprovals: true,
      }),
      makeBotThread("unread", {
        latestRun: {
          runId: "run-done",
          status: "completed",
          requestedAt: "2026-12-09T11:10:00.000Z",
          startedAt: "2026-12-09T11:10:01.000Z",
          completedAt: "2026-12-09T11:30:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
        lastVisitedAt: "2026-12-09T11:00:00.000Z",
      }),
    ];

    const summary = buildBotConversationsSummary({
      environmentId: ENV_ID,
      conversations: [convIdleNew, convNoThread, convUnread, convApproval, convRunning],
      threads,
      now: NOW,
    });

    expect(summary.sortedItems.map((item) => item.conversation.id)).toEqual([
      "running",
      "approval",
      "unread",
      "no-thread",
      "idle-new",
    ]);
    expect(summary.activeCount).toBe(1);
    expect(summary.abnormalCount).toBe(1);
    expect(summary.unreadCount).toBe(1);
    expect(summary.priorityCount).toBe(3);
  });

  it("provides idle fallback status tone and title presentation when a conversation has no cached thread", () => {
    expect(classifyBotConversation(null)).toBe("idle");
    expect(resolveBotConversationStatusTone(null, t)).toEqual({
      label: "Idle",
      pillClassName: "bg-subtle",
      textClassName: "text-foreground-muted",
      dotClassName: "bg-foreground-tertiary",
    });
    expect(resolveBotConversationTitlePresentation(null)).toEqual({
      bold: false,
      colorClassName: "text-foreground-muted",
    });
    expect(resolveBotConversationTitlePresentation(null, { selected: true })).toEqual({
      bold: true,
      colorClassName: "text-primary-text",
    });
  });

  it("derives compact meta tags and clean previews for Bot conversations", () => {
    expect(resolveBotConversationMetaTag(makeConversation("conv_sched_task_1"), t)).toEqual({
      icon: "clock",
      label: "Scheduled",
    });
    expect(resolveBotConversationMetaTag(makeConversation("schedrun:abc"), t)).toEqual({
      icon: "clock",
      label: "Scheduled",
    });
    expect(
      resolveBotConversationMetaTag(makeConversation("c1", { scope: "portfolio" }), t),
    ).toEqual({
      icon: "square.grid.2x2",
      label: "Multi-project",
    });
    expect(resolveBotConversationMetaTag(makeConversation("c2", { scope: "project" }), t)).toEqual({
      icon: "folder",
      label: "Project",
    });
    expect(resolveBotConversationMetaTag(makeConversation("c3", { scope: "bot" }), t)).toBeNull();

    expect(resolveBotConversationPreview(makeConversation("c3", { title: "Main" }), null)).toBe("");
    expect(
      resolveBotConversationPreview(
        makeConversation("c3", { title: "Main" }),
        makeBotThread("c3", {
          title: "Renamed thread title",
          source: { latestVisibleMessage: null } as EnvironmentThreadShell["source"],
        }),
      ),
    ).toBe("Renamed thread title");
  });

  it("hides silent schedule conversations unless abnormal or currently open", () => {
    const normalConv = makeConversation("conv-main", { updatedAt: "2026-12-09T10:00:00.000Z" });
    const silentUnreadConv = makeConversation("conv_sched_silent_1", {
      silent: true,
      updatedAt: "2026-12-09T11:30:00.000Z",
    });
    const silentApprovalConv = makeConversation("conv_sched_silent_2", {
      silent: true,
      updatedAt: "2026-12-09T11:35:00.000Z",
    });

    const threads = [
      makeBotThread("conv-main", { updatedAt: "2026-12-09T10:00:00.000Z" }),
      makeBotThread("conv_sched_silent_1", {
        latestRun: {
          runId: "run-silent",
          status: "completed",
          completedAt: "2026-12-09T11:30:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
        lastVisitedAt: "2026-12-09T11:00:00.000Z",
      }),
      makeBotThread("conv_sched_silent_2", {
        hasPendingApprovals: true,
      }),
    ];

    const summary = buildBotConversationsSummary({
      environmentId: ENV_ID,
      conversations: [normalConv, silentUnreadConv, silentApprovalConv],
      threads,
      now: NOW,
    });

    expect(summary.sortedItems.map((item) => item.conversation.id)).toEqual([
      "conv_sched_silent_2",
      "conv-main",
    ]);
    expect(summary.unreadCount).toBe(0);
    expect(summary.abnormalCount).toBe(1);

    const summaryWhileViewingSilent = buildBotConversationsSummary({
      environmentId: ENV_ID,
      conversations: [normalConv, silentUnreadConv],
      threads,
      currentConversationId: "conv_sched_silent_1",
      now: NOW,
    });
    expect(summaryWhileViewingSilent.sortedItems.map((item) => item.conversation.id)).toEqual([
      "conv_sched_silent_1",
      "conv-main",
    ]);
    expect(summaryWhileViewingSilent.unreadCount).toBe(0);
  });

  it("resolves activeBot without falling back to bots[0] when conversation is outside snapshot", () => {
    const firstBot: BotRosterItem = {
      id: "bot-idea-vault",
      name: "创意收藏夹",
      enabled: true,
      unread: 0,
      needsAction: 0,
      approvals: 0,
      running: 0,
      waiting: 0,
      lastRunStatus: null,
    };
    const targetBot: BotRosterItem = {
      id: "bot-ops",
      name: "增长运营",
      enabled: true,
      unread: 1,
      needsAction: 2,
      approvals: 0,
      running: 0,
      waiting: 0,
      lastRunStatus: "completed",
    };
    const contextOnlyBot: BotProfile = {
      id: "bot-newly-created",
      name: "新创建助手",
      enabled: true,
    };

    // Never falls back to bots[0] ("创意收藏夹") when the conversation isn't in snapshot yet.
    expect(
      resolveActiveBotForThread({
        isBotThread: true,
        bots: [firstBot, targetBot],
        activeBotConversation: null,
        contextBot: null,
      }),
    ).toBeNull();

    // Non-Bot threads always resolve to null even if bots exist.
    expect(
      resolveActiveBotForThread({
        isBotThread: false,
        bots: [firstBot, targetBot],
        activeBotConversation: makeConversation("conv-1", { botId: targetBot.id }),
        contextBot: targetBot,
      }),
    ).toBeNull();

    // Resolves from matched conversation when present.
    expect(
      resolveActiveBotForThread({
        isBotThread: true,
        bots: [firstBot, targetBot],
        activeBotConversation: makeConversation("conv-1", { botId: targetBot.id }),
        contextBot: null,
      }),
    ).toBe(targetBot);

    // Resolves full roster item via authoritative thread-context bot when conversation is missing from snapshot.
    expect(
      resolveActiveBotForThread({
        isBotThread: true,
        bots: [firstBot, targetBot],
        activeBotConversation: null,
        contextBot: { id: targetBot.id, name: targetBot.name, enabled: true },
      }),
    ).toBe(targetBot);

    // Synthesizes a roster item from contextBot when the roster hasn't refreshed the new bot yet.
    expect(
      resolveActiveBotForThread({
        isBotThread: true,
        bots: [firstBot, targetBot],
        activeBotConversation: null,
        contextBot: contextOnlyBot,
      }),
    ).toMatchObject({
      id: "bot-newly-created",
      name: "新创建助手",
      enabled: true,
      needsAction: 0,
      approvals: 0,
    });
  });

  it("merges opened/known conversations with snapshot updates while preferring fresh server data", () => {
    const olderOpened = makeConversation("conv-old", {
      botId: "bot-ops",
      title: "Older Bot Thread",
      updatedAt: "2026-12-01T08:00:00.000Z",
    });
    const staleInKnown = makeConversation("conv-recent", {
      botId: "bot-idea-vault",
      title: "Stale Title",
      updatedAt: "2026-12-09T10:00:00.000Z",
    });
    const freshInSnapshot = makeConversation("conv-recent", {
      botId: "bot-idea-vault",
      title: "Fresh Server Title",
      updatedAt: "2026-12-09T11:30:00.000Z",
    });
    const newestInSnapshot = makeConversation("conv-newest", {
      botId: "bot-default",
      title: "Newest",
      updatedAt: "2026-12-09T11:45:00.000Z",
    });

    const merged = mergeBotvisConversations(
      [freshInSnapshot, newestInSnapshot],
      [olderOpened, staleInKnown],
    );

    expect(merged.map((c) => c.id)).toEqual(["conv-newest", "conv-recent", "conv-old"]);
    expect(merged.find((c) => c.id === "conv-recent")?.title).toBe("Fresh Server Title");
    expect(merged.find((c) => c.id === "conv-old")?.botId).toBe("bot-ops");
  });
});
