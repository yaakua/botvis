import type { ChatGptDotBindingWithRuntime, ChatGptDotMessage } from "@botvis/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  convertChatGptDotMessagesToTimelineEntries,
  extractChatGptDotBindingId,
  findMatchingDotBindingForCodex,
  getChatGptDotBindingSyncPatch,
  isChatGptDotCompanionBot,
  isOfficialChatGptCodexInstance,
  resolveDotStatusMeta,
} from "./ChatGptDotSettings.logic.ts";

describe("ChatGptDotSettings.logic", () => {
  it("detects companion bots and extracts binding IDs from tags or bot ID", () => {
    expect(isChatGptDotCompanionBot({ id: "bot-chatgpt-dot-dot_abc", tags: [] })).toBe(true);
    expect(extractChatGptDotBindingId({ id: "bot-chatgpt-dot-dot_abc", tags: [] })).toBe("dot_abc");
    expect(
      extractChatGptDotBindingId({
        id: "bot-custom",
        tags: ["chatgpt-dot", "chatgpt-dot-binding:dot_xyz"],
      }),
    ).toBe("dot_xyz");
    expect(isChatGptDotCompanionBot({ id: "bot-default", tags: ["supervisor"] })).toBe(false);
    expect(extractChatGptDotBindingId({ id: "bot-default", tags: [] })).toBeNull();
  });

  it("checks official ChatGPT Codex eligibility consistently with server rules", () => {
    expect(
      isOfficialChatGptCodexInstance({
        instanceId: "codex",
        driver: "codex",
        enabled: true,
        authType: "chatgpt",
        authEmail: "user@example.com",
      }),
    ).toBe(true);
    expect(
      isOfficialChatGptCodexInstance({
        instanceId: "codex_botvis_official",
        driver: "codex",
        enabled: true,
        authType: "chatgpt",
        authEmail: "user@example.com",
      }),
    ).toBe(false);
    expect(
      isOfficialChatGptCodexInstance({
        instanceId: "codex_2",
        driver: "codex",
        enabled: true,
        config: { apiBaseUrl: "https://relay.example/v1" },
        authEmail: "user@example.com",
      }),
    ).toBe(false);
    expect(
      isOfficialChatGptCodexInstance({
        instanceId: "codex_3",
        driver: "codex",
        enabled: true,
        authType: "apiKey",
      }),
    ).toBe(false);
  });

  it("converts Dot messages into ChatView timeline entries with image URLs and delivery notes", () => {
    const msgs: ChatGptDotMessage[] = [
      {
        id: "m1",
        bindingId: "dot_1",
        remoteId: null,
        role: "user",
        text: "Check screenshot",
        images: [{ name: "a.png", mimeType: "image/png", sizeBytes: 123 }],
        deliveryState: "unconfirmed",
        error: false,
        streaming: false,
        createdAt: "2026-12-25T00:00:00.000Z",
        updatedAt: "2026-12-25T00:00:00.000Z",
      },
      {
        id: "m2",
        bindingId: "dot_1",
        remoteId: "web:r2",
        role: "assistant",
        text: "Working on it",
        images: [],
        deliveryState: null,
        error: false,
        streaming: true,
        createdAt: "2026-12-25T00:00:01.000Z",
        updatedAt: "2026-12-25T00:00:01.000Z",
      },
    ];
    const entries = convertChatGptDotMessagesToTimelineEntries(msgs, {
      bindingId: "dot_1",
      getImageUrl: (b, name) => `/api/dot/${b}/img/${name}`,
      locale: "zh",
    });
    expect(entries).toHaveLength(2);
    expect(entries[0]?.kind).toBe("message");
    if (entries[0]?.kind === "message") {
      expect(entries[0].message.text).toContain("发送未确认");
      expect(entries[0].message.text).toContain("![a.png](/api/dot/dot_1/img/a.png)");
    }
    if (entries[1]?.kind === "message") {
      expect(entries[1].message.streaming).toBe(true);
    }
  });

  it("matches existing bindings and formats status labels", () => {
    const binding: ChatGptDotBindingWithRuntime = {
      id: "dot_1",
      displayName: "Dot 1",
      enabled: true,
      transport: "managed_chrome",
      deliveryMode: "local_reference",
      profileId: "p1",
      profilePath: "/tmp/p1",
      dotUrl: "https://chatgpt.com/dots/1",
      codexInstanceId: "codex_work",
      expectedEmail: "work@example.com",
      verifiedEmail: "work@example.com",
      accountHash: "abc123",
      companionBotId: "bot-chatgpt-dot-dot_1",
      companionConversationId: "conv-chatgpt-dot-dot_1",
      createdAt: "2026-12-25T00:00:00.000Z",
      updatedAt: "2026-12-25T00:00:00.000Z",
      runtime: {
        status: "connected",
        connected: true,
        awaitingLogin: false,
        syncing: false,
        sending: false,
        activity: null,
        lastSyncAt: null,
        lastError: null,
        queuedCount: 0,
        browserOpen: true,
        browserName: "chrome",
      },
    };
    expect(findMatchingDotBindingForCodex([binding], "codex_work", null)?.id).toBe("dot_1");
    expect(findMatchingDotBindingForCodex([binding], "other", "WORK@example.com")?.id).toBe(
      "dot_1",
    );
    expect(resolveDotStatusMeta("connected", "zh").label).toBe("已连接");
    expect(resolveDotStatusMeta("paused", "en").label).toBe("Paused");

    expect(
      getChatGptDotBindingSyncPatch(binding, {
        displayName: "Dot 1",
        transport: "managed_chrome",
        deliveryMode: "local_reference",
      }),
    ).toBeNull();
    expect(
      getChatGptDotBindingSyncPatch(binding, {
        displayName: "Dot 1",
        transport: "ego_browser",
        deliveryMode: "local_reference",
      }),
    ).toEqual({ transport: "ego_browser" });
    expect(
      getChatGptDotBindingSyncPatch(binding, {
        displayName: "  Dot Work  ",
        transport: "ego_browser",
        deliveryMode: "inline_text",
      }),
    ).toEqual({
      displayName: "Dot Work",
      transport: "ego_browser",
      deliveryMode: "inline_text",
    });
  });
});
