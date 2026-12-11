import { describe, expect, it } from "vite-plus/test";

import {
  buildFallbackNotes,
  buildReleaseNotesPrompt,
  isReleaseChoreCommit,
  parseNumstatSortedFiles,
  shouldIgnoreDiffFile,
} from "./generate-bilingual-release-notes.mjs";

describe("generate-bilingual-release-notes", () => {
  it("detects release-prep chore commits without hiding feature commits", () => {
    expect(isReleaseChoreCommit("6b44dc68cc chore(release): prepare Botvis v1.1.8")).toBe(true);
    expect(isReleaseChoreCommit("8fc4dedfbe chore: release v1.1.7")).toBe(true);
    expect(isReleaseChoreCommit("21907ae293 fix(botvis): scope remote Bot view")).toBe(false);
  });

  it("filters noise files and ranks remaining source files by churn", () => {
    expect(shouldIgnoreDiffFile("pnpm-lock.yaml")).toBe(true);
    expect(shouldIgnoreDiffFile("apps/web/package.json")).toBe(true);
    expect(shouldIgnoreDiffFile("packages/botvis-web/src/foo.test.ts")).toBe(true);
    expect(shouldIgnoreDiffFile("apps/web/src/components/chat/PendingApprovalDialog.tsx")).toBe(
      false,
    );

    const numstat = [
      "1\t1\tapps/web/package.json",
      "114\t0\tpackages/botvis-web/src/components/BotvisTasksSidebarSection.logic.test.ts",
      "273\t0\tapps/web/src/components/chat/PendingApprovalDialog.tsx",
      "471\t10\tpackages/botvis-web/src/components/BotvisTasksSidebarSection.tsx",
      "36\t0\tapps/desktop-wails/internal/scheduler/service.go",
    ].join("\n");

    expect(parseNumstatSortedFiles(numstat)).toEqual([
      "packages/botvis-web/src/components/BotvisTasksSidebarSection.tsx",
      "apps/web/src/components/chat/PendingApprovalDialog.tsx",
      "apps/desktop-wails/internal/scheduler/service.go",
    ]);
  });

  it("includes diff context in prompts when only release-prep commits exist", () => {
    const { systemPrompt, userPrompt } = buildReleaseNotesPrompt({
      version: "1.1.8",
      channel: "latest",
      releaseType: "shell",
      commits: ["6b44dc68cc chore(release): prepare Botvis v1.1.8"],
      diffStat: "apps/web/src/components/chat/PendingApprovalDialog.tsx | 273 +++",
      diffExcerpt: "diff --git a/apps/web/src/components/chat/PendingApprovalDialog.tsx",
    });

    expect(systemPrompt).toContain("STRICTLY FORBIDDEN filler bullets");
    expect(userPrompt).toContain("release-prep only");
    expect(userPrompt).toContain("Changed files (git diff --stat):");
    expect(userPrompt).toContain("PendingApprovalDialog.tsx");
    expect(userPrompt).toContain("Code diff excerpt:");
  });

  it("omits release-prep commits from fallback notes and summarizes changed modules instead", () => {
    const fallback = buildFallbackNotes(
      "1.1.8",
      ["6b44dc68cc chore(release): prepare Botvis v1.1.8"],
      [
        "packages/botvis-web/src/components/BotvisTasksSidebarSection.tsx",
        "apps/web/src/components/chat/PendingApprovalDialog.tsx",
      ],
    );

    expect(fallback.zh.items.join(" ")).not.toContain("chore(release)");
    expect(fallback.zh.items[0]).toContain("packages/botvis-web");
    expect(fallback.en.items[0]).toContain("apps/web");
  });
});
