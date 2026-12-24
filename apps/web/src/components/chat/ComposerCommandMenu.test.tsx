import { describe, expect, it } from "vite-plus/test";

import { composerSuggestionOptionId, type ComposerCommandItem } from "./ComposerCommandMenu";
import { searchSlashCommandItems } from "./composerSlashCommandSearch";

describe("composerSuggestionOptionId", () => {
  it("keeps whitespace, escape-like paths, and malformed UTF-16 distinct", () => {
    const paths = [
      "docs/my file.md",
      "docs/my_file.md",
      "docs/my%20file.md",
      "docs/my\tfile.md",
      "docs/\ud800.md",
      "docs/\ud801.md",
      "docs/\udc00.md",
      "docs/\ufffd.md",
      "docs/\\ud800.md",
      "docs/\ud83d\ude80.md",
    ];
    const ids = paths.map((path) => composerSuggestionOptionId("suggestions", `path:file:${path}`));

    expect(new Set(ids).size).toBe(paths.length);
    for (const id of ids) expect(id).not.toMatch(/\s|[\ud800-\udfff]/u);
    expect(composerSuggestionOptionId("other-composer", paths[0]!)).not.toBe(
      composerSuggestionOptionId("suggestions", paths[0]!),
    );
  });
});

describe("searchSlashCommandItems", () => {
  const items: ReadonlyArray<Extract<ComposerCommandItem, { type: "slash-command" }>> = [
    {
      id: "slash:model",
      type: "slash-command",
      command: "model",
      label: "/model",
      description: "切换当前会话的回复模型",
    },
    {
      id: "slash:publish-bot",
      type: "slash-command",
      command: "publish-bot",
      label: "/publish-bot",
      description:
        "将本地自建 Bot 或协同集群上架到 Botvis 商城：自动脱敏、生成双语文案与可选素材并提审。",
    },
    {
      id: "slash:update-bot",
      type: "slash-command",
      command: "update-bot",
      label: "/update-bot",
      description:
        "自动化更新 Bot 商城版本（发新版）：对比线上差异、推荐 SemVer 版本号、起草更新日志并提审。",
    },
  ];

  it("matches /publish-bot and /update-bot by English command and Chinese keywords", () => {
    expect(searchSlashCommandItems(items, "publish")[0]?.id).toBe("slash:publish-bot");
    expect(searchSlashCommandItems(items, "上架")[0]?.id).toBe("slash:publish-bot");
    expect(searchSlashCommandItems(items, "update")[0]?.id).toBe("slash:update-bot");
    expect(searchSlashCommandItems(items, "更新")[0]?.id).toBe("slash:update-bot");
    expect(searchSlashCommandItems(items, "发新版")[0]?.id).toBe("slash:update-bot");
  });
});
