import { describe, expect, it } from "vite-plus/test";
import type { ProactiveBriefingCard, ProactiveSuggestion } from "@botvis/contracts";
import {
  computeSnoozePresets,
  extractProactiveBriefingCard,
  getReverseActionForSuggestionStatus,
  mergeProactiveBriefingCardWithLiveSuggestions,
  resolveProactiveEvidenceTarget,
} from "./ProactiveBriefingCard.logic.ts";

function makeSuggestion(overrides: Partial<ProactiveSuggestion> = {}): ProactiveSuggestion {
  return {
    id: "psug_1",
    botId: "bot-default",
    openLoopId: "loop_1",
    category: "forgotten_followup",
    priority: "high",
    deliveryChannel: "bot_chat",
    title: "Update website intro",
    whatFound: "Version shipped without website update",
    whyNow: "Just released",
    whatCanDo: "Check status",
    primaryActionLabel: "Check",
    actionKind: "chat_prompt",
    actionPrompt: "Check website intro",
    actionPayload: {},
    targetProjectIds: [],
    evidence: [],
    analysisMeta: {
      passKind: "periodic",
      modelLabel: null,
      dataScopes: ["conversations"],
      estimatedTokens: 0,
      confidence: 0.9,
      score: 0.81,
      analyzedAt: "2026-12-25T10:00:00.000Z",
    },
    conversationId: "conv-default",
    messageId: "msg_1",
    inboxTaskId: null,
    status: "pending",
    feedbackAction: null,
    feedbackNote: null,
    snoozedUntil: null,
    dedupeKey: "sug:1",
    createdAt: "2026-12-25T10:00:00.000Z",
    updatedAt: "2026-12-25T10:00:00.000Z",
    resolvedAt: null,
    ...overrides,
  };
}

describe("ProactiveBriefingCard.logic", () => {
  it("extracts briefing cards and merges live suggestion updates", () => {
    const item = makeSuggestion();
    const card = extractProactiveBriefingCard({
      proactiveCard: {
        briefingId: "pbrf_1",
        passKind: "periodic",
        generatedAt: "2026-12-25T10:00:00.000Z",
        suggestionIds: ["psug_1"],
        items: [item],
      },
    });
    expect(card).not.toBeNull();
    const live = makeSuggestion({ status: "snoozed", snoozedUntil: "2026-12-26T09:00:00.000Z" });
    const merged = mergeProactiveBriefingCardWithLiveSuggestions(card as ProactiveBriefingCard, [
      live,
    ]);
    expect(merged.items[0]?.status).toBe("snoozed");
  });

  it("computes snooze presets, reverse actions, and evidence jump targets", () => {
    const presets = computeSnoozePresets(new Date("2026-12-25T10:00:00.000Z"));
    expect(presets.map((p) => p.id)).toEqual(["3h", "tomorrow_9am", "next_monday_9am"]);
    expect(getReverseActionForSuggestionStatus("snoozed")?.action).toBe("unsnooze");
    expect(getReverseActionForSuggestionStatus("muted_category")?.action).toBe("unmute_category");
    expect(getReverseActionForSuggestionStatus("dismissed")?.action).toBe("reopen");
    expect(getReverseActionForSuggestionStatus("pending")).toBeNull();

    expect(
      resolveProactiveEvidenceTarget({
        kind: "thread",
        refId: "botvis:conv:conv-abc",
        threadId: "botvis:conv:conv-abc",
      }),
    ).toEqual({ kind: "conversation", conversationId: "conv-abc" });
    expect(
      resolveProactiveEvidenceTarget({
        kind: "task",
        refId: "task_123",
      }),
    ).toEqual({ kind: "task", taskId: "task_123" });
    expect(
      resolveProactiveEvidenceTarget({
        kind: "secret",
        refId: "API_KEY",
      }),
    ).toEqual({ kind: "vault" });
  });
});
