import { describe, expect, it } from "vite-plus/test";

import {
  applyProjectMentionsToMessage,
  extractBotConversationIdFromThreadId,
  isBotConversationThreadId,
  isInternalBotvisChatProject,
  selectCoreProjectTags,
} from "./projectIdentity";

describe("isInternalBotvisChatProject", () => {
  it("matches by fixed internal project id", () => {
    expect(isInternalBotvisChatProject({ id: "botvis-chat-project" })).toBe(true);
  });

  it("matches botvis-chat workspace paths when named Botvis or under a botvis parent directory", () => {
    expect(
      isInternalBotvisChatProject({
        name: "Botvis",
        path: "/Users/dev/workspace/botvis-chat/",
      }),
    ).toBe(true);
    expect(
      isInternalBotvisChatProject({
        title: "Custom",
        workspaceRoot: "/Users/dev/.botvis/botvis-chat",
      }),
    ).toBe(true);
    expect(
      isInternalBotvisChatProject({
        realPath: "/Users/dev/workspace/.botvis-verify/botvis-chat\\",
      }),
    ).toBe(true);
  });

  it("rejects ordinary user projects including ones named botvis outside botvis-chat", () => {
    expect(
      isInternalBotvisChatProject({
        id: "proj-1",
        name: "botvis",
        workspaceRoot: "/Users/dev/workspace/github/botvis",
      }),
    ).toBe(false);
    expect(
      isInternalBotvisChatProject({
        id: "proj-2",
        name: "other",
        path: "/Users/dev/workspace/other/botvis-chat",
      }),
    ).toBe(false);
    expect(isInternalBotvisChatProject({ id: "proj-3", name: "empty" })).toBe(false);
  });
});

describe("bot conversation thread id helpers", () => {
  it("recognizes valid botvis conversation thread ids and extracts conversation ids", () => {
    expect(isBotConversationThreadId("botvis:conv:conv-123")).toBe(true);
    expect(extractBotConversationIdFromThreadId("botvis:conv:conv-123")).toBe("conv-123");

    expect(isBotConversationThreadId("botvis:conv:conv-123:r42")).toBe(true);
    expect(extractBotConversationIdFromThreadId("botvis:conv:conv-123:r42")).toBe("conv-123");

    expect(isBotConversationThreadId("botvis:conv:conv-yt-1:r-run-abc")).toBe(true);
    expect(extractBotConversationIdFromThreadId("botvis:conv:conv-yt-1:r-run-abc")).toBe(
      "conv-yt-1",
    );
  });

  it("returns false and null for non-bot or malformed thread ids", () => {
    expect(isBotConversationThreadId(null)).toBe(false);
    expect(isBotConversationThreadId(undefined)).toBe(false);
    expect(isBotConversationThreadId("")).toBe(false);
    expect(isBotConversationThreadId("thread-1")).toBe(false);
    expect(isBotConversationThreadId("botvis:task:task-1")).toBe(false);
    expect(isBotConversationThreadId("botvis:conv:")).toBe(false);
    expect(isBotConversationThreadId("botvis:conv::r1")).toBe(false);

    expect(extractBotConversationIdFromThreadId("botvis:task:task-1")).toBeNull();
    expect(extractBotConversationIdFromThreadId("botvis:conv:")).toBeNull();
    expect(extractBotConversationIdFromThreadId("botvis:conv::r1")).toBeNull();
  });
});

describe("selectCoreProjectTags", () => {
  it("prioritizes user tags and framework tags over kind and generic tags", () => {
    expect(
      selectCoreProjectTags(
        {
          kind: "web",
          userTags: ["core"],
          derivedTags: ["git", "web", "nextjs", "workspace"],
        },
        3,
      ),
    ).toEqual(["core", "nextjs", "web"]);
  });

  it("demotes redundant parent tags and omits ignored values", () => {
    expect(
      selectCoreProjectTags(
        {
          kind: "unknown",
          userTags: ["", "unknown"],
          derivedTags: ["react", "nextjs", "typescript", "none"],
        },
        3,
      ),
    ).toEqual(["nextjs", "typescript", "react"]);
  });

  it("caps output to maxTags and returns empty array for non-positive caps", () => {
    expect(
      selectCoreProjectTags(
        {
          kind: "app",
          userTags: [],
          derivedTags: ["python", "django", "ios"],
        },
        2,
      ),
    ).toEqual(["django", "ios"]);
    expect(selectCoreProjectTags({ kind: "web", derivedTags: ["vite"] }, 0)).toEqual([]);
  });
});

describe("applyProjectMentionsToMessage", () => {
  it("prepends missing project mentions cleanly", () => {
    expect(applyProjectMentionsToMessage("Check CI status", ["botvis", "relay"])).toBe(
      "@botvis @relay Check CI status",
    );
    expect(applyProjectMentionsToMessage("", ["botvis", "relay"])).toBe("@botvis @relay");
    expect(applyProjectMentionsToMessage("  Run tests", [])).toBe("  Run tests");
  });

  it("skips projects already present without skipping prefix-overlapping names", () => {
    expect(
      applyProjectMentionsToMessage("Check @botvis and @botvis-web status", [
        "botvis",
        "relay",
        "BOTVIS",
      ]),
    ).toBe("@relay Check @botvis and @botvis-web status");

    expect(
      applyProjectMentionsToMessage("Check @botvis-web please", ["botvis", "botvis-web"]),
    ).toBe("@botvis Check @botvis-web please");
  });

  it("handles punctuation-terminated and whitespace-containing project names", () => {
    expect(applyProjectMentionsToMessage("Audit @relay, then deploy", ["relay", "api"])).toBe(
      "@api Audit @relay, then deploy",
    );
    expect(applyProjectMentionsToMessage("Check logs", ["My App"])).toBe('@"My App" Check logs');
    expect(applyProjectMentionsToMessage('Check @"My App" logs', ["My App", "relay"])).toBe(
      '@relay Check @"My App" logs',
    );
  });
});
