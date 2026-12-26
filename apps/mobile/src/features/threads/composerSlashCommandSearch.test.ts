import { describe, expect, it } from "vite-plus/test";
import type { ServerProviderSkill } from "@t3tools/contracts";

import {
  applyStandaloneSlashPaletteItem,
  countSlashCommandCategories,
  detectNewlyTypedComposerTrigger,
  filterSlashItemsByCategory,
  rankMobileSlashCommandItems,
  type SlashMenuItem,
} from "./composerSlashCommandSearch";

function makeSkill(
  name: string,
  overrides: Partial<ServerProviderSkill> = {},
): ServerProviderSkill {
  return {
    name,
    description: "",
    path: `/skills/${name}/SKILL.md`,
    enabled: true,
    ...overrides,
  };
}

describe("composerSlashCommandSearch", () => {
  const items: SlashMenuItem[] = [
    {
      id: "cmd:fleet",
      type: "slash-command",
      command: "fleet",
      label: "/fleet",
      description: "Run parallel agents in isolated worktrees",
    },
    {
      id: "cmd:publish-bot",
      type: "slash-command",
      command: "publish-bot",
      label: "/publish-bot",
      description: "Publish a local Bot to the Bot Store",
    },
    {
      id: "cmd:update-bot",
      type: "slash-command",
      command: "update-bot",
      label: "/update-bot",
      description: "Update a published Bot version",
    },
    {
      id: "pcmd:goal",
      type: "provider-slash-command",
      command: { name: "goal", description: "Run an autonomous goal loop" },
      label: "/goal",
      description: "Run an autonomous goal loop",
    },
    {
      id: "skill:webcafe-keyword-api",
      type: "skill",
      skill: makeSkill("webcafe-keyword-api", {
        description: "Query real Google Ads keyword data",
      }),
      label: "webcafe-keyword-api",
      description: "Query real Google Ads keyword data",
    },
    {
      id: "skill:gdrive",
      type: "skill",
      skill: makeSkill("gdrive", {
        description: "Browse Google Drive files",
      }),
      label: "gdrive",
      description: "Browse Google Drive files",
    },
  ];

  it("ranks prefix command matches above description-only skill matches", () => {
    const ranked = rankMobileSlashCommandItems(items, "g");
    expect(ranked.slice(0, 3).map((item) => item.id)).toEqual([
      "pcmd:goal",
      "skill:gdrive",
      "skill:webcafe-keyword-api",
    ]);
  });

  it("matches Botvis built-in commands by Chinese aliases", () => {
    expect(rankMobileSlashCommandItems(items, "上架")[0]?.id).toBe("cmd:publish-bot");
    expect(rankMobileSlashCommandItems(items, "更新")[0]?.id).toBe("cmd:update-bot");
    expect(rankMobileSlashCommandItems(items, "并行")[0]?.id).toBe("cmd:fleet");
  });

  it("counts and filters slash command categories cleanly", () => {
    expect(countSlashCommandCategories(items)).toEqual({
      all: 6,
      builtin: 3,
      provider: 1,
      skill: 2,
    });
    expect(filterSlashItemsByCategory(items, "builtin").map((item) => item.id)).toEqual([
      "cmd:fleet",
      "cmd:publish-bot",
      "cmd:update-bot",
    ]);
    expect(filterSlashItemsByCategory(items, "provider").map((item) => item.id)).toEqual([
      "pcmd:goal",
    ]);
    expect(filterSlashItemsByCategory(items, "skill").map((item) => item.id)).toEqual([
      "skill:webcafe-keyword-api",
      "skill:gdrive",
    ]);
  });

  it("applies standalone palette items by hoisting slash commands and inserting skills inline", () => {
    const goalItem = items.find((item) => item.id === "pcmd:goal");
    const gdriveItem = items.find((item) => item.id === "skill:gdrive");
    if (!goalItem || !gdriveItem) throw new Error("Expected fixtures");

    expect(
      applyStandaloneSlashPaletteItem({
        draftMessage: "帮我走完整个流程",
        cursor: 8,
        item: goalItem,
      }),
    ).toEqual({
      text: "/goal 帮我走完整个流程",
      cursor: 14,
    });

    expect(
      applyStandaloneSlashPaletteItem({
        draftMessage: "Check",
        cursor: 5,
        item: gdriveItem,
      }),
    ).toEqual({
      text: "Check $gdrive ",
      cursor: 14,
    });
  });

  it("auto-detects newly typed triggers while ignoring continuing edits, URLs, paths, and deletions", () => {
    expect(detectNewlyTypedComposerTrigger("", "/")).toEqual({
      kind: "slash-command",
      query: "",
      rangeStart: 0,
      rangeEnd: 1,
    });
    expect(detectNewlyTypedComposerTrigger("帮我走完流程 — ", "帮我走完流程 — /")).toEqual({
      kind: "slash-command",
      query: "",
      rangeStart: 9,
      rangeEnd: 10,
    });
    expect(detectNewlyTypedComposerTrigger("帮我走完流程", "帮我走完流程，/")).toEqual({
      kind: "slash-command",
      query: "",
      rangeStart: 7,
      rangeEnd: 8,
    });
    expect(detectNewlyTypedComposerTrigger("check ", "check @")).toEqual({
      kind: "path",
      query: "",
      rangeStart: 6,
      rangeEnd: 7,
    });
    // Continuing to type inside an already-triggered token does not re-open the popup.
    expect(detectNewlyTypedComposerTrigger("帮我走完流程 — /", "帮我走完流程 — /g")).toBeNull();
    // Deletions, prose slashes (macOS/Windows), and multi-char pastes do not open the popup.
    expect(detectNewlyTypedComposerTrigger("hello /g", "hello /")).toBeNull();
    expect(detectNewlyTypedComposerTrigger("macOS", "macOS/")).toBeNull();
    expect(detectNewlyTypedComposerTrigger("see ", "see https://botvis.dev/")).toBeNull();
  });
});
