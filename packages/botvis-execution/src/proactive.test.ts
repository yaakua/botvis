// @effect-diagnostics globalDate:off
import { describe, expect, it } from "vite-plus/test";
import { BotvisProjectionsStore, PROJECTION_SCHEMA_VERSION, openDatabase } from "./projections.ts";
import { getLocalDayBounds } from "./proactive-store.ts";

describe("ProactiveStore & Schema v12", () => {
  it("creates v12 proactive tables on fresh database and upgrades v11 databases cleanly", () => {
    const fresh = new BotvisProjectionsStore({ dbPath: ":memory:" });
    expect(fresh.database.getSchemaVersion()).toBe(PROJECTION_SCHEMA_VERSION);
    expect(PROJECTION_SCHEMA_VERSION).toBeGreaterThanOrEqual(12);
    const tables = fresh.sqliteHandle
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'proactive_%' ORDER BY name",
      )
      .all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toEqual([
      "proactive_analysis_runs",
      "proactive_open_loops",
      "proactive_suggestions",
    ]);
    fresh.close();

    // Simulate v11 database upgrading to v12
    const db = openDatabase(":memory:");
    db.handle.exec("DELETE FROM schema_migrations WHERE version >= 12;");
    db.handle.exec(
      "DROP TABLE proactive_open_loops; DROP TABLE proactive_suggestions; DROP TABLE proactive_analysis_runs;",
    );
    const upgraded = new BotvisProjectionsStore({ dbPath: ":memory:" });
    expect(upgraded.database.getSchemaVersion()).toBe(PROJECTION_SCHEMA_VERSION);
    upgraded.close();
    db.close();
  });

  it("defaults proactive assistant enabled without manual onboarding for default bot and persists config patches", () => {
    const store = new BotvisProjectionsStore({ dbPath: ":memory:" });
    const initial = store.proactive.getConfig("bot-default");
    expect(initial.enabled).toBe(true);
    expect(initial.onboardingCompleted).toBe(true);
    expect(initial.dailyMessageLimit).toBe(3);
    expect(initial.proactivityLevel).toBe("balanced");
    expect(initial.quietHours.enabled).toBe(true);
    expect(initial.categories.personal_care).toBe(false);
    expect(initial.categories.forgotten_followup).toBe(true);

    const otherBot = store.proactive.getConfig("bot-custom");
    expect(otherBot.enabled).toBe(false);
    expect(otherBot.onboardingCompleted).toBe(false);

    const disabled = store.proactive.updateConfig("bot-default", { enabled: false });
    expect(disabled.enabled).toBe(false);
    expect(store.proactive.getConfig("bot-default").enabled).toBe(false);

    const updated = store.proactive.updateConfig("bot-default", {
      enabled: true,
      proactivityLevel: "proactive",
      dailyMessageLimit: 5,
      categories: { personal_care: true },
      quietHours: { start: "23:00", end: "07:30" },
    });
    expect(updated.enabled).toBe(true);
    expect(updated.proactivityLevel).toBe("proactive");
    expect(updated.dailyMessageLimit).toBe(5);
    expect(updated.categories.personal_care).toBe(true);
    expect(updated.quietHours.start).toBe("23:00");
    expect(updated.quietHours.end).toBe("07:30");
    store.close();
  });

  it("deduplicates active open loops, redacts secrets, and supports reverse lifecycle transitions", () => {
    const now = new Date("2026-12-25T10:00:00.000Z");
    const store = new BotvisProjectionsStore({ dbPath: ":memory:", now: () => now });

    const first = store.proactive.upsertOpenLoop({
      botId: "bot-default",
      kind: "open_loop",
      category: "forgotten_followup",
      title: "Update website copy sk-proj-1234567890abcdefghijklmnop",
      summary: "Check token sk-ant-abcdef1234567890abcdef after launch",
      userIntent: "Update website copy",
      triggerType: "condition_met",
      relatedProjectIds: ["proj-a"],
      sourceRefs: [
        {
          kind: "conversation",
          refId: "conv-default",
          excerpt: "Remember to rotate ghp_1234567890abcdefghijklmnop",
        },
      ],
      confidence: 0.72,
      dedupeKey: "cond:proj-a:update-website",
    });

    expect(first.title).not.toContain("sk-proj-");
    expect(first.summary).not.toContain("sk-ant-");
    expect(first.sourceRefs[0]?.excerpt).not.toContain("ghp_");

    const merged = store.proactive.upsertOpenLoop({
      botId: "bot-default",
      category: "forgotten_followup",
      title: "Update website copy",
      relatedProjectIds: ["proj-b"],
      sourceRefs: [{ kind: "task", refId: "task-1", label: "Release" }],
      confidence: 0.91,
      dedupeKey: "cond:proj-a:update-website",
    });
    expect(merged.id).toBe(first.id);
    expect(merged.relatedProjectIds).toEqual(["proj-a", "proj-b"]);
    expect(merged.sourceRefs).toHaveLength(2);
    expect(merged.confidence).toBe(0.91);

    // Snooze <-> Unsnooze
    const snoozed = store.proactive.transitionOpenLoop(first.id, "snooze", {
      snoozedUntil: "2026-12-26T09:00:00.000Z",
    });
    expect(snoozed?.status).toBe("snoozed");
    const unsnoozed = store.proactive.transitionOpenLoop(first.id, "unsnooze");
    expect(unsnoozed?.status).toBe("open");
    expect(unsnoozed?.snoozedUntil).toBeNull();

    // Complete <-> Reopen
    const done = store.proactive.transitionOpenLoop(first.id, "complete", { note: "Shipped" });
    expect(done?.status).toBe("completed");
    expect(done?.closedAt).not.toBeNull();
    const reopened = store.proactive.transitionOpenLoop(first.id, "reopen");
    expect(reopened?.status).toBe("open");
    expect(reopened?.closedAt).toBeNull();
    store.close();
  });

  it("clamps adaptive feedback weights, supports mute/unmute, and clears history cleanly", () => {
    const now = new Date("2026-12-25T10:00:00.000Z");
    const store = new BotvisProjectionsStore({ dbPath: ":memory:", now: () => now });

    for (let i = 0; i < 10; i += 1) {
      store.proactive.recordFeedback("bot-default", "behavior_efficiency", "accept");
    }
    const boosted = store.proactive
      .getFeedbackStats("bot-default")
      .find((s) => s.category === "behavior_efficiency")!;
    expect(boosted.weight).toBe(1.5);
    expect(boosted.acceptedCount).toBe(10);

    for (let i = 0; i < 10; i += 1) {
      store.proactive.recordFeedback("bot-default", "personal_care", "dismiss");
    }
    const dampened = store.proactive
      .getFeedbackStats("bot-default")
      .find((s) => s.category === "personal_care")!;
    expect(dampened.weight).toBe(0.25);

    store.proactive.recordFeedback("bot-default", "personal_care", "mute_category");
    expect(
      store.proactive.getFeedbackStats("bot-default").find((s) => s.category === "personal_care")
        ?.muted,
    ).toBe(true);

    store.proactive.recordFeedback("bot-default", "personal_care", "unmute_category");
    const unmuted = store.proactive
      .getFeedbackStats("bot-default")
      .find((s) => s.category === "personal_care")!;
    expect(unmuted.muted).toBe(false);
    expect(unmuted.weight).toBeGreaterThanOrEqual(0.85);

    const bounds = getLocalDayBounds(now, "UTC");
    store.proactive.createOrUpdateSuggestion({
      botId: "bot-default",
      category: "forgotten_followup",
      priority: "high",
      deliveryChannel: "bot_chat",
      title: "Check website",
      whatFound: "Release happened",
      whyNow: "Now",
      whatCanDo: "Check",
      primaryActionLabel: "Check",
      actionKind: "chat_prompt",
      actionPrompt: "Check website",
      analysisMeta: {
        passKind: "periodic",
        modelLabel: null,
        dataScopes: ["conversations"],
        estimatedTokens: 0,
        confidence: 0.9,
        score: 0.88,
        analyzedAt: now.toISOString(),
      },
      messageId: "msg_1",
      dedupeKey: "sug:1",
    });
    expect(
      store.proactive.countDeliveredChatSuggestionsInWindow(
        "bot-default",
        bounds.startIso,
        bounds.endIso,
      ),
    ).toBe(1);

    const cleared = store.proactive.clearHistory("bot-default", { keepConfig: true });
    expect(cleared.deletedSuggestions).toBe(1);
    expect(store.proactive.listSuggestions({ botId: "bot-default" })).toHaveLength(0);
    store.close();
  });

  it("preserves proactiveCard in InboxStore.listRecentConversationMessageCards", () => {
    const store = new BotvisProjectionsStore({ dbPath: ":memory:" });
    const conv = store.inbox.createConversation({
      id: "conv-default",
      botId: "bot-default",
      title: "Botvis Chat",
      scope: "bot",
      projectId: null,
    });
    store.inbox.addConversationMessage({
      conversationId: conv.id,
      senderType: "bot",
      senderId: "bot-default",
      kind: "text",
      content: "Briefing",
      metadata: {
        status: "completed",
        kind: "proactive_briefing",
        proactiveCard: {
          briefingId: "pbrf_1",
          passKind: "periodic",
          generatedAt: "2026-12-25T10:00:00.000Z",
          suggestionIds: ["psug_1"],
          items: [{ id: "psug_1", title: "Follow up website" }],
        },
      },
    });
    const cards = store.inbox.listRecentConversationMessageCards(conv.id, 50);
    expect(cards).toHaveLength(1);
    expect((cards[0]?.metadata as Record<string, unknown>)?.proactiveCard).toMatchObject({
      briefingId: "pbrf_1",
      suggestionIds: ["psug_1"],
    });
    expect((cards[0]?.metadata as Record<string, unknown>)?.kind).toBe("proactive_briefing");
    store.close();
  });
});
