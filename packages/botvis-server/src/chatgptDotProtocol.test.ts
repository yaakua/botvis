// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";
import type { ChatGptDotMessage } from "@botvis/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  BOTVIS_DOT_IMAGES_END,
  BOTVIS_DOT_IMAGES_START,
  buildDotForwardPayload,
  buildDotForwardSnapshotMessage,
  buildEgoBrowserDotRelayScript,
  canBindChatGptDot,
  decodeDotLocalImagesWire,
  encodeDotLocalImagesWire,
  hashChatGptEmail,
  isEligibleOfficialChatGptCodexProvider,
  isSafeManagedProfilePath,
  isValidChatGptDotUrl,
  isValidDotLocalImageName,
  LEGACY_CODORI_IMAGES_END,
  LEGACY_CODORI_IMAGES_START,
  mergeDotWebMessages,
  reconcileDotMessagesOnStartup,
} from "./chatgptDotProtocol.ts";

describe("chatgptDotProtocol", () => {
  it("validates official ChatGPT Dot URLs strictly", () => {
    expect(isValidChatGptDotUrl("https://chatgpt.com/dots/abc123~def456")).toBe(true);
    expect(isValidChatGptDotUrl("https://chatgpt.com/dots/abc123?tab=1")).toBe(false);
    expect(isValidChatGptDotUrl("https://chatgpt.com/dots/abc123#top")).toBe(false);
    expect(isValidChatGptDotUrl("https://evil.example/dots/abc123")).toBe(false);
    expect(isValidChatGptDotUrl("https://chatgpt.com/dots")).toBe(false);
  });

  it("enforces 1-to-1 profile, URL, Codex instance, and email hash isolation", () => {
    const emailHash = hashChatGptEmail("Alice@Example.com ");
    expect(emailHash).toBe(hashChatGptEmail("alice@example.com"));

    const existing = [
      {
        id: "dot_1",
        profileId: "chatgpt-dot-dot_1",
        dotUrl: "https://chatgpt.com/dots/one",
        codexInstanceId: "codex",
        accountHash: emailHash,
      },
    ];

    expect(
      canBindChatGptDot(
        {
          id: "dot_2",
          profileId: "chatgpt-dot-dot_1",
          dotUrl: "https://chatgpt.com/dots/two",
          codexInstanceId: "codex_2",
          accountHash: "otherhash123",
        },
        existing,
      ).ok,
    ).toBe(false);

    expect(
      canBindChatGptDot(
        {
          id: "dot_2",
          profileId: "chatgpt-dot-dot_2",
          dotUrl: "https://chatgpt.com/dots/one",
          codexInstanceId: "codex_2",
          accountHash: "otherhash123",
        },
        existing,
      ).ok,
    ).toBe(false);

    expect(
      canBindChatGptDot(
        {
          id: "dot_2",
          profileId: "chatgpt-dot-dot_2",
          dotUrl: "https://chatgpt.com/dots/two",
          codexInstanceId: "codex",
          accountHash: "otherhash123",
        },
        existing,
      ).ok,
    ).toBe(false);

    expect(
      canBindChatGptDot(
        {
          id: "dot_2",
          profileId: "chatgpt-dot-dot_2",
          dotUrl: "https://chatgpt.com/dots/two",
          codexInstanceId: "codex_2",
          accountHash: emailHash,
        },
        existing,
      ).ok,
    ).toBe(false);

    expect(
      canBindChatGptDot(
        {
          id: "dot_2",
          profileId: "chatgpt-dot-dot_2",
          dotUrl: "https://chatgpt.com/dots/two",
          codexInstanceId: "codex_2",
          accountHash: "otherhash123",
        },
        existing,
      ).ok,
    ).toBe(true);
  });

  it("validates UUID image names and decodes both Botvis and legacy CODORI markers", () => {
    const uuidName = "4F7748E0-5181-4593-A3AD-04CAB6904692.png";
    expect(isValidDotLocalImageName(uuidName)).toBe(true);
    expect(isValidDotLocalImageName("../../secret.png")).toBe(false);
    expect(isValidDotLocalImageName("not-a-uuid.png")).toBe(false);

    const wire = encodeDotLocalImagesWire({
      text: "Inspect this",
      imageNames: [uuidName],
      imageDir: "/tmp/images/dot_1",
    });
    expect(wire).toContain(`${BOTVIS_DOT_IMAGES_START}${uuidName}${BOTVIS_DOT_IMAGES_END}`);

    const decoded = decodeDotLocalImagesWire(wire);
    expect(decoded).toEqual({
      text: "Inspect this",
      imageNames: [uuidName],
      markerFormat: "botvis",
    });

    const legacyWire = `Legacy text\n\n${LEGACY_CODORI_IMAGES_START}${uuidName}${LEGACY_CODORI_IMAGES_END}\nnote`;
    expect(decodeDotLocalImagesWire(legacyWire)).toEqual({
      text: "Legacy text",
      imageNames: [uuidName],
      markerFormat: "legacy_codori",
    });
  });

  it("formats forward payloads for full, recent, reference, and snapshot handoffs", () => {
    const messages = Array.from({ length: 25 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      text: `msg-${i + 1}`,
    }));
    const full = buildDotForwardPayload({
      sourceTitle: "Main Task",
      sourceReference: "thread-1",
      workspaceRoot: "/repo/app",
      messages,
      mode: "full",
    });
    expect(full).toContain("msg-1");
    expect(full).toContain("msg-25");
    expect(full).toContain("/repo/app");

    const recent = buildDotForwardPayload({
      sourceTitle: "Main Task",
      sourceReference: "thread-1",
      workspaceRoot: "/repo/app",
      messages,
      mode: "recent",
    });
    expect(recent).not.toContain("msg-1\n");
    expect(recent).toContain("msg-25");
    expect(recent).toContain("已省略更早的 5 条消息");

    const ref = buildDotForwardPayload({
      sourceTitle: "Main Task",
      sourceReference: "thread-1",
      workspaceRoot: "/repo/app",
      messages,
      mode: "reference",
    });
    expect(ref).toContain("thread-1");
    expect(ref).not.toContain("msg-25");
    expect(ref).not.toContain("/repo/app");

    const snap = buildDotForwardSnapshotMessage({
      localSessionId: "sess-1",
      snapshotPath: "/data/handoffs/sess-1/snap.md",
      sourceTitle: "Main Task",
    });
    expect(snap).toContain("sess-1");
    expect(snap).toContain("/data/handoffs/sess-1/snap.md");
  });

  it("merges streamed messages in place without reverting on flicker and links sent confirmations", () => {
    const localOutbound: ChatGptDotMessage = {
      id: "local-1",
      bindingId: "dot_1",
      remoteId: null,
      role: "user",
      text: "Hello Dot",
      images: [],
      deliveryState: "sending",
      error: false,
      streaming: false,
      createdAt: "2026-12-25T00:00:00.000Z",
      updatedAt: "2026-12-25T00:00:00.000Z",
    };

    const confirmed = mergeDotWebMessages({
      bindingId: "dot_1",
      existing: [localOutbound],
      incoming: [
        { id: "r-user", mine: true, text: "Hello Dot" },
        { id: "r-bot", mine: false, text: "First part" },
      ],
      seenIds: new Set(),
      initialized: true,
      sentLocalId: "local-1",
      sentRemoteId: "r-user",
      streaming: true,
      nowIso: "2026-12-25T00:00:01.000Z",
    });
    expect(confirmed.messages[0]?.remoteId).toBe("web:r-user");
    expect(confirmed.messages[0]?.deliveryState).toBe("sent");
    expect(confirmed.messages[1]?.text).toBe("First part");
    expect(confirmed.messages[1]?.streaming).toBe(true);

    // Shorter prefix or empty flicker while streaming must be ignored.
    const flicker = mergeDotWebMessages({
      bindingId: "dot_1",
      existing: confirmed.messages,
      incoming: [{ id: "r-bot", mine: false, text: "First" }],
      seenIds: confirmed.seenIds,
      initialized: true,
      streaming: true,
      nowIso: "2026-12-25T00:00:02.000Z",
    });
    expect(flicker.changed).toBe(false);
    expect(flicker.messages[1]?.text).toBe("First part");

    const done = mergeDotWebMessages({
      bindingId: "dot_1",
      existing: confirmed.messages,
      incoming: [{ id: "r-bot", mine: false, text: "First part, done." }],
      seenIds: confirmed.seenIds,
      initialized: true,
      streaming: false,
      nowIso: "2026-12-25T00:00:03.000Z",
    });
    expect(done.changed).toBe(true);
    expect(done.messages[1]?.text).toBe("First part, done.");
    expect(done.messages[1]?.streaming).toBe(false);
  });

  it("reconciles in-flight and queued sends on startup without silent retries", () => {
    const base = {
      bindingId: "dot_1",
      remoteId: null,
      role: "user" as const,
      text: "hi",
      images: [],
      error: false,
      streaming: false,
      createdAt: "2026-12-25T00:00:00.000Z",
      updatedAt: "2026-12-25T00:00:00.000Z",
    };
    const res = reconcileDotMessagesOnStartup([
      { ...base, id: "1", deliveryState: "sending" },
      { ...base, id: "2", deliveryState: "queued" },
      { ...base, id: "3", deliveryState: "sent" },
    ]);
    expect(res.changed).toBe(true);
    expect(res.messages.map((m) => m.deliveryState)).toEqual(["unconfirmed", "unsent", "sent"]);
  });

  it("identifies only official ChatGPT OAuth Codex instances and safe profile paths", () => {
    expect(
      isEligibleOfficialChatGptCodexProvider({
        instanceId: "codex",
        driver: "codex",
        enabled: true,
        auth: { type: "chatgpt", email: "me@example.com", label: "ChatGPT Pro 200 Subscription" },
      }),
    ).toBe(true);
    expect(
      isEligibleOfficialChatGptCodexProvider({
        instanceId: "codex_botvis_official",
        driver: "codex",
        enabled: true,
        auth: { type: "chatgpt", email: "me@example.com" },
      }),
    ).toBe(false);
    expect(
      isEligibleOfficialChatGptCodexProvider(
        {
          instanceId: "codex_relay",
          driver: "codex",
          enabled: true,
          auth: { type: "chatgpt", email: "me@example.com" },
        },
        { config: { relayProvider: "gettoken" } },
      ),
    ).toBe(false);
    expect(
      isEligibleOfficialChatGptCodexProvider({
        instanceId: "codex_key",
        driver: "codex",
        enabled: true,
        auth: { type: "apiKey", label: "OpenAI API Key" },
      }),
    ).toBe(false);
    expect(
      isEligibleOfficialChatGptCodexProvider({
        instanceId: "claude",
        driver: "claudeAgent",
        enabled: true,
        auth: { type: "chatgpt", email: "me@example.com" },
      }),
    ).toBe(false);

    expect(isSafeManagedProfilePath("/root/profiles/dot_1", "/root/profiles", NodePath)).toBe(true);
    expect(isSafeManagedProfilePath("/root/profiles", "/root/profiles", NodePath)).toBe(false);
    expect(isSafeManagedProfilePath("/root/other/dot_1", "/root/profiles", NodePath)).toBe(false);
  });

  it("generates ego-browser relay script that reuses ego-browser profile and scans open tabs", () => {
    const script = buildEgoBrowserDotRelayScript();
    expect(script).toContain("await createTaskSpace(NAME)");
    expect(script).not.toContain("{ profileId: binding.profileId }");
    expect(script).toContain("await task.tabs()");
    expect(script).toContain('input.action !== "prepare"');
  });
});
