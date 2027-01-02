import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { getBotvisAccountBalanceSnapshot } from "~/state/botvisAccountBalance";

import {
  clearBotvisChatReturnTarget,
  closeBotvisConnectorsModal,
  closeBotvisCreditTopupModal,
  consumeBotvisChatReturnTarget,
  getBotvisStoreSnapshot,
  isEphemeralStreamingMessageEvent,
  loadBotvisWorkspaceLists,
  matchesBotvisRefreshFilter,
  readBotProjects,
  readWorkspaceBots,
  bumpBotvisEventVersion,
  openBotvisAllSessionsDialog,
  openBotvisAttentionDrawer,
  openBotvisBotSettings,
  openBotvisConnectorsModal,
  openBotvisCreditTopupModal,
  openBotvisScheduleDrawer,
  openBotvisTaskDrawer,
  openBotvisWelcomeOnboarding,
  resetBotvisForEnvironmentSwitch,
  resetBotvisNavigationStateForTest,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisChatReturnTarget,
  setBotvisWorkspaceMode,
  subscribeBotvisStore,
  retainBotvisEventStream,
  subscribeProactiveNotifications,
  startBotvisNewChatWithPromptDraft,
  syncBotvisAccountSummary,
  syncBotvisBots,
  syncBotvisConversations,
  syncBotvisInboxSnapshot,
  updateBotvisBadges,
  upsertBotvisConversation,
} from "./BotvisContext.tsx";
import {
  getBotvisSchedulesSnapshot,
  setBotvisSchedulesSnapshot,
} from "../components/taskRunReadStateStore.ts";
import { sortBotsByCreatedAt } from "../sorting.ts";

describe("BotvisContext navigation return target", () => {
  it("records a bot conversation return target and restores bot, conversation, and mode on consume", () => {
    resetBotvisNavigationStateForTest();

    selectBotvisBot("bot-2");
    selectBotvisConversation("bot-2", "conv-42");

    setBotvisChatReturnTarget({
      kind: "bot",
      botId: "bot-2",
      conversationId: "conv-42",
      botName: "Ops Bot",
      conversationTitle: "Deploy triage",
    });

    setBotvisWorkspaceMode("tasks");
    // Simulate another bot or view changing before user returns
    selectBotvisConversation("bot-1", "conv-1");

    const consumed = consumeBotvisChatReturnTarget();
    expect(consumed).toEqual({
      kind: "bot",
      botId: "bot-2",
      conversationId: "conv-42",
      botName: "Ops Bot",
      conversationTitle: "Deploy triage",
    });

    // Second consume returns null since target was cleared
    expect(consumeBotvisChatReturnTarget()).toBeNull();

    // Explicit clear wipes any pending return target cleanly
    setBotvisChatReturnTarget({
      kind: "bot",
      botId: "bot-1",
      conversationId: null,
    });
    clearBotvisChatReturnTarget();
    expect(consumeBotvisChatReturnTarget()).toBeNull();
  });

  it("sorts synced bots by createdAt descending so newly added bots appear first", () => {
    const ordered = sortBotsByCreatedAt([
      { id: "bot-a", name: "Alpha", createdAt: "2026-05-01T08:00:00.000Z" },
      { id: "bot-z", name: "Zeta", createdAt: "2026-05-01T10:00:00.000Z" },
      { id: "bot-m", name: "Mid", createdAt: "2026-05-01T09:00:00.000Z" },
    ]);
    expect(ordered.map((b) => b.id)).toEqual(["bot-z", "bot-m", "bot-a"]);

    // Verify syncBotvisBots does not crash and accepts roster items.
    syncBotvisBots([
      {
        id: "bot-a",
        name: "Alpha",
        enabled: true,
        unread: 0,
        needsAction: 0,
        approvals: 0,
        running: 0,
        waiting: 0,
        lastRunStatus: null,
        createdAt: "2026-05-01T08:00:00.000Z",
      },
      {
        id: "bot-z",
        name: "Zeta",
        enabled: true,
        unread: 0,
        needsAction: 0,
        approvals: 0,
        running: 0,
        waiting: 0,
        lastRunStatus: null,
        createdAt: "2026-05-01T10:00:00.000Z",
      },
    ]);
  });

  it("skips store notifications when selecting the already-active bot", () => {
    resetBotvisNavigationStateForTest();
    selectBotvisBot("bot-1");

    const listener = vi.fn();
    const unsubscribe = subscribeBotvisStore(listener);
    try {
      selectBotvisBot("bot-1");
      expect(listener).not.toHaveBeenCalled();

      selectBotvisBot("bot-2");
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it("closes bot settings and detail drawers when switching to another bot or re-selecting the active bot", () => {
    resetBotvisNavigationStateForTest();

    openBotvisBotSettings("bot-1", "defaults");
    openBotvisTaskDrawer("task-sub-1");
    openBotvisScheduleDrawer("sched-1");
    openBotvisAttentionDrawer();
    openBotvisAllSessionsDialog();
    expect(getBotvisStoreSnapshot().botSettingsOpen).toBe(true);
    expect(getBotvisStoreSnapshot().activeTaskId).toBe("task-sub-1");
    expect(getBotvisStoreSnapshot().activeScheduleTarget).toEqual({
      kind: "botvis",
      scheduleId: "sched-1",
    });

    // Switching to another bot must land directly in chat view with drawers dismissed.
    selectBotvisBot("bot-2");
    const afterSwitch = getBotvisStoreSnapshot();
    expect(afterSwitch.selectedBotId).toBe("bot-2");
    expect(afterSwitch.workspaceMode).toBe("bot");
    expect(afterSwitch.botSettingsOpen).toBe(false);
    expect(afterSwitch.activeTaskId).toBeNull();
    expect(afterSwitch.activeScheduleTarget).toBeNull();
    expect(afterSwitch.attentionDrawerOpen).toBe(false);
    expect(afterSwitch.allSessionsDialogOpen).toBe(false);

    // Re-selecting the same bot while on its settings page also returns to chat.
    openBotvisBotSettings("bot-2", "tasks");
    selectBotvisBot("bot-2");
    expect(getBotvisStoreSnapshot().botSettingsOpen).toBe(false);

    // Inline settings save can explicitly preserve settings view.
    openBotvisBotSettings("bot-2", "defaults");
    selectBotvisBot("bot-2", { keepSettingsOpen: true });
    expect(getBotvisStoreSnapshot().botSettingsOpen).toBe(true);
  });

  it("closes bot settings when consuming a chat return target", () => {
    resetBotvisNavigationStateForTest();

    openBotvisBotSettings("bot-1", "schedules");
    setBotvisChatReturnTarget({
      kind: "bot",
      botId: "bot-1",
      conversationId: "conv-1",
    });
    setBotvisWorkspaceMode("tasks");

    consumeBotvisChatReturnTarget();
    const snap = getBotvisStoreSnapshot();
    expect(snap.workspaceMode).toBe("bot");
    expect(snap.botSettingsOpen).toBe(false);
    expect(snap.selectedBotId).toBe("bot-1");
  });

  it("tracks credit top-up modal options and clears them when closed", () => {
    resetBotvisNavigationStateForTest();
    const onRetryAfterTopup = vi.fn();

    openBotvisCreditTopupModal({
      reason: "insufficient_balance",
      onRetryAfterTopup,
    });
    expect(getBotvisStoreSnapshot().creditTopupModalOpen).toBe(true);
    expect(getBotvisStoreSnapshot().creditTopupModalOptions?.reason).toBe("insufficient_balance");
    expect(getBotvisStoreSnapshot().creditTopupModalOptions?.onRetryAfterTopup).toBe(
      onRetryAfterTopup,
    );

    closeBotvisCreditTopupModal();
    expect(getBotvisStoreSnapshot().creditTopupModalOpen).toBe(false);
    expect(getBotvisStoreSnapshot().creditTopupModalOptions).toBeNull();
  });

  it("isolates late account updates from the previous host after switching", () => {
    const local = EnvironmentId.make("account-local");
    const remote = EnvironmentId.make("account-remote");
    const signedOut = {
      connected: false,
      authType: null,
      webUrl: "https://botvis.dev",
      gatewayUrl: "https://gateway.botvis.dev",
      sessionId: null,
      expiresAt: null,
      user: null,
      wallet: null,
      lastSyncedAt: null,
      lastError: null,
      rechargeUrl: "https://botvis.dev/credits",
      sessionsManageUrl: "https://botvis.dev/account",
    };
    const signedIn = { ...signedOut, connected: true, authType: "desktop_oauth" as const };
    resetBotvisForEnvironmentSwitch(local);
    syncBotvisAccountSummary(signedOut, local);
    openBotvisWelcomeOnboarding();
    resetBotvisForEnvironmentSwitch(remote);
    expect(getBotvisStoreSnapshot().welcomeOnboardingOpen).toBe(false);
    expect(getBotvisStoreSnapshot().accountSummary).toBeNull();

    syncBotvisAccountSummary(signedIn, remote);
    syncBotvisAccountSummary(signedOut, local);
    expect(getBotvisStoreSnapshot().accountSummary).toBe(signedIn);
    expect(getBotvisAccountBalanceSnapshot(remote).account).toBe(signedIn);
    expect(getBotvisAccountBalanceSnapshot(local).account).toBe(signedOut);
    resetBotvisForEnvironmentSwitch(null);
  });

  it("ignores late bots, conversations, inbox, and schedules from the previous host after switching back to local", () => {
    const local = EnvironmentId.make("host-local");
    const remote = EnvironmentId.make("host-remote");

    try {
      resetBotvisForEnvironmentSwitch(remote);
      setBotvisSchedulesSnapshot({
        environmentId: remote,
        schedules: [
          {
            id: "sched-remote",
            botId: "bot-remote",
            name: "Remote Nightly",
            promptTemplate: "run",
            enabled: true,
            cron: "0 0 * * *",
            timezone: "UTC",
            targetScope: "global",
            projectScopeMode: "inherit_bot",
            targetProjectIds: [],
            concurrencyPolicy: "skip",
            misfirePolicy: "skip",
            maxActiveOccurrences: 1,
            notifyPolicy: "always",
            nextRunAt: null,
            lastRunAt: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        occurrences: [],
      });
      expect(getBotvisSchedulesSnapshot(remote).schedules).toHaveLength(1);

      // Switch back to local: remote schedules must be cleared immediately.
      resetBotvisForEnvironmentSwitch(local);
      expect(getBotvisSchedulesSnapshot(local).schedules).toEqual([]);
      expect(getBotvisSchedulesSnapshot(local).loaded).toBe(false);

      // Local loads its own bot & conversation.
      syncBotvisBots(
        [
          {
            id: "bot-local",
            name: "Local Bot",
            role: "General",
            avatar: "🤖",
            enabled: true,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            running: 0,
            pendingConfirmations: 0,
            hasUnreadCompletion: false,
            lastCompletedAt: null,
            lastReadAt: null,
          } as never,
        ],
        local,
      );
      syncBotvisConversations(
        [
          {
            id: "conv-local",
            botId: "bot-local",
            title: "Local chat",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          } as never,
        ],
        local,
      );
      updateBotvisBadges({ unreadTasks: 1 }, local);

      // Late in-flight responses from the previous remote host must NOT overwrite local state.
      syncBotvisBots(
        [
          {
            id: "bot-remote",
            name: "Remote Bot",
            role: "General",
            avatar: "🛰️",
            enabled: true,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            running: 0,
            pendingConfirmations: 0,
            hasUnreadCompletion: false,
            lastCompletedAt: null,
            lastReadAt: null,
          } as never,
        ],
        remote,
      );
      syncBotvisConversations(
        [
          {
            id: "conv-remote",
            botId: "bot-remote",
            title: "Remote chat",
            createdAt: "2026-01-02T00:00:00.000Z",
            updatedAt: "2026-01-02T00:00:00.000Z",
          } as never,
        ],
        remote,
      );
      upsertBotvisConversation(
        {
          id: "conv-remote-2",
          botId: "bot-remote",
          title: "Remote chat 2",
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        } as never,
        remote,
      );
      syncBotvisInboxSnapshot({ inboxTasks: [{ id: "task-remote" } as never] }, remote);
      updateBotvisBadges({ unreadTasks: 99 }, remote);

      const snap = getBotvisStoreSnapshot();
      expect(snap.activeEnvironmentId).toBe(local);
      expect(snap.bots.map((b) => b.id)).toEqual(["bot-local"]);
      expect(snap.conversations.map((c) => c.id)).toEqual(["conv-local"]);
      expect(snap.inboxTasks).toEqual([]);
      expect(snap.badges.unreadTasks).toBe(1);
    } finally {
      resetBotvisForEnvironmentSwitch(null);
    }
  });

  it("tracks connectors modal unavailable server names and clears them when closed", () => {
    resetBotvisNavigationStateForTest();

    openBotvisConnectorsModal({
      unavailableServerNames: ["rube", " pencil ", "rube", ""],
    });
    expect(getBotvisStoreSnapshot().connectorsModalOpen).toBe(true);
    expect(getBotvisStoreSnapshot().connectorsModalOptions?.unavailableServerNames).toEqual([
      "rube",
      "pencil",
    ]);

    closeBotvisConnectorsModal();
    expect(getBotvisStoreSnapshot().connectorsModalOpen).toBe(false);
    expect(getBotvisStoreSnapshot().connectorsModalOptions).toBeNull();
  });
});

describe("workspace list reads", () => {
  it("shares simultaneous reads, but isolates hosts, refreshes and subsequent retries", async () => {
    const api = {
      baseUrl: "",
      listBots: vi.fn(async () => []).mockRejectedValueOnce(new Error("offline")),
      listInboxTasks: async () => [],
      listRootGroups: async () => [],
      listConversationsWithMeta: async () => ({
        conversations: [],
        archivedCount: 2,
        archivedCountByBot: { assistant: 2 },
      }),
    };
    const env = EnvironmentId.make("local");
    const read = () => loadBotvisWorkspaceLists(api, env);
    const first = read();
    const same = read();
    const roster = readWorkspaceBots(api, env).catch(() => null);
    expect(api.listBots).toHaveBeenCalledTimes(1);
    const other = loadBotvisWorkspaceLists(api, EnvironmentId.make("other"));
    const moved = loadBotvisWorkspaceLists({ ...api, baseUrl: "https://other.test" }, env);
    bumpBotvisEventVersion(env);
    const refreshed = read();
    expect(api.listBots).toHaveBeenCalledTimes(4);
    expect(await same).toBe(await first);
    expect((await first).bots).toBeNull();
    expect(await roster).toBeNull();
    expect((await first).conversations?.archivedCountByBot).toEqual({ assistant: 2 });
    for (const result of await Promise.all([other, moved, refreshed, read()])) {
      expect(result.bots).toEqual([]);
    }
    expect(api.listBots).toHaveBeenCalledTimes(5);
  });

  it("keeps simultaneous project lists separate for different bots", async () => {
    const api = {
      baseUrl: "",
      getBotProjects: vi.fn(async (botId: string) => ({
        botId,
        projectScope: { mode: "all" as const },
        projects: [],
      })),
    };
    const [a, b, repeated] = await Promise.all([
      readBotProjects(api, null, "a"),
      readBotProjects(api, null, "b"),
      readBotProjects(api, null, "a"),
    ]);
    expect(a).toBe(repeated);
    expect(a).not.toBe(b);
    expect(api.getBotProjects).toHaveBeenCalledTimes(2);
  });
});

describe("refresh filtering and ephemeral streaming events", () => {
  it("identifies ephemeral streaming message ticks while preserving terminal and domain events", () => {
    expect(
      isEphemeralStreamingMessageEvent({
        id: "evt_live_abc",
        globalSeq: 0,
        aggregateType: "conversation",
        aggregateId: "conv-1",
        sequence: 0,
        type: "conversation.message_updated",
        payload: { conversationId: "conv-1", messageId: "msg-1", status: "streaming" },
        occurredAt: "2026-12-25T00:00:00.000Z",
      }),
    ).toBe(true);

    expect(
      isEphemeralStreamingMessageEvent({
        id: "evt_123",
        globalSeq: 5,
        aggregateType: "conversation",
        aggregateId: "conv-1",
        sequence: 0,
        type: "conversation.message_updated",
        payload: { conversationId: "conv-1", messageId: "msg-1", status: "streaming" },
        occurredAt: "2026-12-25T00:00:00.000Z",
      }),
    ).toBe(true);

    expect(
      isEphemeralStreamingMessageEvent({
        id: "evt_456",
        globalSeq: 6,
        aggregateType: "conversation",
        aggregateId: "conv-1",
        sequence: 3,
        type: "conversation.message_updated",
        payload: { conversationId: "conv-1", messageId: "msg-1", status: "completed" },
        occurredAt: "2026-12-25T00:00:00.000Z",
      }),
    ).toBe(false);

    expect(
      isEphemeralStreamingMessageEvent({
        id: "evt_789",
        globalSeq: 7,
        aggregateType: "task",
        aggregateId: "task-1",
        sequence: 1,
        type: "task.updated",
        payload: { status: "running" },
        occurredAt: "2026-12-25T00:00:00.000Z",
      }),
    ).toBe(false);
  });

  it("matches manual batches and matching aggregateTypes/eventTypes while skipping unrelated domains", () => {
    const manualBatch = {
      manual: true,
      aggregateTypes: new Set<string>(),
      eventTypes: new Set<string>(),
    };
    const unrelatedBatch = {
      manual: false,
      aggregateTypes: new Set(["secret"]),
      eventTypes: new Set(["secret.updated"]),
    };
    const matchingEventBatch = {
      manual: false,
      aggregateTypes: new Set(["bot"]),
      eventTypes: new Set(["bot.sidebar_preferences_updated"]),
    };

    expect(
      matchesBotvisRefreshFilter(manualBatch, { eventTypes: ["bot.sidebar_preferences_updated"] }),
    ).toBe(true);
    expect(
      matchesBotvisRefreshFilter(unrelatedBatch, {
        eventTypes: ["bot.sidebar_preferences_updated"],
      }),
    ).toBe(false);
    expect(
      matchesBotvisRefreshFilter(matchingEventBatch, {
        eventTypes: ["bot.sidebar_preferences_updated"],
      }),
    ).toBe(true);
    expect(
      matchesBotvisRefreshFilter(matchingEventBatch, { aggregateTypes: ["task", "bot"] }),
    ).toBe(true);
    expect(matchesBotvisRefreshFilter(unrelatedBatch, { aggregateTypes: ["task", "bot"] })).toBe(
      false,
    );
  });
});

it("keeps distinct proactive notifications when the analysis result arrives in the same SSE chunk", async () => {
  const frames = ["first", "first", "second", "done"].map((id) => ({
    id,
    type: id === "done" ? "proactive.analyzed" : "proactive.desktop_notify",
    payload: { eventId: id },
  }));
  const received: string[] = [];
  const stop = subscribeProactiveNotifications((event) => received.push(event.id));
  const finished = Promise.withResolvers<void>();
  const unsubscribe = subscribeBotvisStore(() => {
    if (getBotvisStoreSnapshot().lastEvent?.id === "done") finished.resolve();
  });
  const mock = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      new Response(frames.map((frame) => "data: " + JSON.stringify(frame) + "\n\n").join("")),
    );
  const release = retainBotvisEventStream(null, "http://localhost");
  try {
    await finished.promise;
    expect(received).toEqual(["first", "second"]);
  } finally {
    release();
    unsubscribe();
    stop();
    mock.mockRestore();
  }
});

it("opens a separate draft without losing the reminder's original conversation", () => {
  resetBotvisNavigationStateForTest();
  selectBotvisBot("bot-default");
  selectBotvisConversation("bot-default", "conv-source");
  startBotvisNewChatWithPromptDraft("bot-default", "Check the latest build");
  const snapshot = getBotvisStoreSnapshot();
  expect(snapshot.draftConversationByBot["bot-default"]).toBe(true);
  expect(snapshot.selectedConversationByBot["bot-default"]).toBe("conv-source");
  expect(snapshot.pendingAssetComposerDraft).toMatchObject({
    botId: "bot-default",
    conversationId: null,
    draftText: "Check the latest build",
  });
  resetBotvisNavigationStateForTest();
});
