import { describe, expect, it } from "vite-plus/test";

import { stripLegacyBotPromptWrapper } from "./botvisPromptDisplay";

describe("stripLegacyBotPromptWrapper", () => {
  it.each([
    ["[Role: Release Manager]\nDo release prep.\n\n---\n\n  Ship v2.1 today  ", "Ship v2.1 today"],
    [
      "[Active Memory & Ontology Context]\n- Prefers concise summaries\n\n---\n\nSummarize open PRs",
      "Summarize open PRs",
    ],
    [
      "[Workspace Context Note]\nWorkspace: /repo\n\n---\n\nCheck build status",
      "Check build status",
    ],
    ["[Project Action Guidance]\nInspect git history.\n\n---\n\nAudit commits", "Audit commits"],
    [
      "[Role: Planner]\nContext\n\n---\n\n[Workspace Context Note]\nRepo A\n\n---\n\nRun smoke checks",
      "Run smoke checks",
    ],
  ])("strips legacy bot prompt prefix: %s", (input, expected) => {
    expect(stripLegacyBotPromptWrapper(input)).toBe(expected);
  });

  it("keeps ordinary user messages intact even when they contain a divider", () => {
    const plain = "Compare options:\n\n---\n\nOption A vs Option B";
    expect(stripLegacyBotPromptWrapper(plain)).toBe(plain);
  });

  it("returns original text when no separator exists or the trailing body is empty", () => {
    const withoutSeparator = "[Role: Helper]\nJust text without separator";
    expect(stripLegacyBotPromptWrapper(withoutSeparator)).toBe(withoutSeparator);

    const emptyTrailing = "[Role: Helper]\nWrapped header\n\n---\n\n   \n";
    expect(stripLegacyBotPromptWrapper(emptyTrailing)).toBe(emptyTrailing);
  });
});
