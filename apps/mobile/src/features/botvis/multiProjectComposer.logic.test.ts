import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  addInlineMention,
  applyProjectMentions,
  clearSelectedProjectMentions,
  consumeSelectedProjectMentions,
  filterBotsByQuery,
  filterProjectsByQuery,
  filterSchedulesByQuery,
  getProjectPathTail,
  getSelectedProjectMentions,
  hasInlineMention,
  normalizeProjectMentionNames,
  partitionManagedProjects,
  rankQuickTapProjectPills,
  removeInlineMention,
  resetSelectedProjectMentionsStoreForTests,
  setSelectedProjectMentions,
  subscribeSelectedProjectMentions,
  toggleInlineMention,
  toggleProjectMention,
  toggleProjectMentionName,
} from "./multiProjectComposer.logic";

describe("multiProjectComposer.logic store", () => {
  beforeEach(() => {
    resetSelectedProjectMentionsStoreForTests();
  });

  it("tracks, toggles, clears, and consumes selected project mentions per threadKey", () => {
    const keyA = "env-1:botvis:conv:conv-a";
    const keyB = "env-1:botvis:conv:conv-b";

    let notifications = 0;
    const unsubscribe = subscribeSelectedProjectMentions(() => {
      notifications += 1;
    });

    expect(getSelectedProjectMentions(keyA)).toEqual([]);

    toggleProjectMention(keyA, "botvis-core");
    toggleProjectMention(keyA, "web-app");
    toggleProjectMention(keyB, "api-server");

    expect(getSelectedProjectMentions(keyA)).toEqual(["botvis-core", "web-app"]);
    expect(getSelectedProjectMentions(keyB)).toEqual(["api-server"]);
    expect(notifications).toBe(3);

    // Case-insensitive toggle removes existing selection.
    toggleProjectMention(keyA, "BOTVIS-CORE");
    expect(getSelectedProjectMentions(keyA)).toEqual(["web-app"]);

    // Stable snapshot when setting identical list.
    const refBefore = getSelectedProjectMentions(keyA);
    setSelectedProjectMentions(keyA, ["web-app", "web-app"]);
    expect(getSelectedProjectMentions(keyA)).toBe(refBefore);
    expect(notifications).toBe(4);

    // Consuming returns selections and clears only that threadKey.
    expect(consumeSelectedProjectMentions(keyA)).toEqual(["web-app"]);
    expect(getSelectedProjectMentions(keyA)).toEqual([]);
    expect(consumeSelectedProjectMentions(keyA)).toEqual([]);
    expect(getSelectedProjectMentions(keyB)).toEqual(["api-server"]);

    clearSelectedProjectMentions(keyB);
    expect(getSelectedProjectMentions(keyB)).toEqual([]);

    unsubscribe();
  });
});

describe("multiProjectComposer.logic helpers", () => {
  const allProjects = [
    {
      id: "p-core",
      name: "botvis-core",
      workspaceRoot: "/Users/dev/workspace/botvis-core",
      status: "active",
      derivedTags: ["typescript", "react"],
      updatedAt: "2026-12-08T10:00:00.000Z",
    },
    {
      id: "p-web",
      name: "marketing-site",
      workspaceRoot: "/Users/dev/workspace/marketing-site",
      status: "active",
      derivedTags: ["astro", "web"],
      updatedAt: "2026-12-08T12:00:00.000Z",
    },
    {
      id: "p-api",
      name: "billing-api",
      workspaceRoot: "/Users/dev/workspace/billing-api",
      status: "active",
      derivedTags: ["go", "backend"],
      updatedAt: "2026-12-07T08:00:00.000Z",
    },
    {
      id: "p-missing",
      name: "archived-repo",
      workspaceRoot: "/Users/dev/workspace/archived-repo",
      status: "missing",
    },
    {
      id: "botvis-chat-project",
      name: "Botvis",
      workspaceRoot: "/Users/dev/.botvis/botvis-chat",
      status: "active",
    },
  ];

  it("normalizes and toggles project mention names without duplicates", () => {
    expect(normalizeProjectMentionNames([" @alpha ", "Alpha", "", "beta"])).toEqual([
      "alpha",
      "beta",
    ]);
    expect(toggleProjectMentionName(["alpha", "beta"], "ALPHA")).toEqual(["beta"]);
    expect(toggleProjectMentionName(["alpha"], "gamma")).toEqual(["alpha", "gamma"]);
  });

  it("partitions managed vs unmanaged active projects and excludes internal projects", () => {
    const { managed, unmanaged } = partitionManagedProjects({
      allProjects,
      managedProjects: [allProjects[2]!, allProjects[0]!],
    });

    expect(managed.map((p) => p.id)).toEqual(["p-api", "p-core"]);
    expect(unmanaged.map((p) => p.id)).toEqual(["p-web"]);
  });

  it("ranks quick-tap project pills by managed priority and recency, excluding selected ones", () => {
    const pills = rankQuickTapProjectPills({
      managedProjects: [allProjects[2]!, allProjects[0]!],
      allProjects,
      selectedNames: ["botvis-core"],
      excludeSelected: true,
      limit: 4,
    });

    expect(pills.map((p) => p.name)).toEqual(["billing-api"]);

    const withFallback = rankQuickTapProjectPills({
      managedProjects: [allProjects[2]!],
      allProjects,
      selectedNames: ["billing-api"],
      excludeSelected: true,
      includeUnmanagedFallback: true,
      limit: 4,
    });
    expect(withFallback.map((p) => p.name)).toEqual(["marketing-site", "botvis-core"]);

    const includingSelected = rankQuickTapProjectPills({
      managedProjects: [allProjects[2]!, allProjects[0]!],
      allProjects,
      selectedNames: ["billing-api"],
      excludeSelected: false,
      includeUnmanagedFallback: true,
      limit: 4,
    });
    expect(includingSelected.map((p) => p.name)).toEqual([
      "billing-api",
      "botvis-core",
      "marketing-site",
    ]);
  });

  it("filters projects, bots, and schedules by search query", () => {
    expect(filterProjectsByQuery(allProjects.slice(0, 3), "astro").map((p) => p.id)).toEqual([
      "p-web",
    ]);
    // Must not match shared parent directory segments like "/Users/dev/workspace/..." or substring "pa" inside "workspace".
    expect(
      filterProjectsByQuery(
        [
          {
            id: "p-1",
            name: "know-me-quiz-xhs",
            workspaceRoot: "/Users/yangkui/workspace/game/know-me-quiz-xhs",
            derivedTags: ["workspace", "react"],
          },
          {
            id: "p-2",
            name: "payment-service",
            workspaceRoot: "/Users/yangkui/workspace/payment-service",
            derivedTags: ["workspace"],
          },
        ],
        "pa",
      ).map((p) => p.id),
    ).toEqual(["p-2"]);
    expect(getProjectPathTail({ workspaceRoot: "/Users/dev/workspace/botvis-core" })).toBe(
      ".../workspace/botvis-core",
    );

    const bots = [
      { id: "b1", name: "OpsBot", enabled: true, customRoleLabel: "Domain Ops" },
      { id: "b2", name: "ReleaseBot", enabled: true, role: "worker" },
      { id: "b3", name: "DisabledBot", enabled: false },
    ];
    expect(filterBotsByQuery(bots, "release", { excludeBotId: "b1" }).map((b) => b.id)).toEqual([
      "b2",
    ]);
    expect(filterBotsByQuery(bots, "", { excludeBotId: "b1" }).map((b) => b.id)).toEqual(["b2"]);

    const schedules = [
      { id: "s1", botId: "b1", name: "NightlyAudit", cron: "0 2 * * *", enabled: true },
      { id: "s2", botId: "b2", name: "WeeklyDigest", cron: "0 9 * * 1", enabled: false },
    ];
    const filteredSchedules = filterSchedulesByQuery(schedules, "", { currentBotId: "b1" });
    expect(filteredSchedules.owned.map((s) => s.id)).toEqual(["s1"]);
    expect(filteredSchedules.other.map((s) => s.id)).toEqual(["s2"]);
  });

  it("adds, removes, and toggles inline @bot and @schedule mentions cleanly", () => {
    expect(addInlineMention("", "ReleaseBot")).toBe("@ReleaseBot ");
    expect(addInlineMention("Check deploy", "ReleaseBot")).toBe("Check deploy @ReleaseBot ");
    expect(addInlineMention("Check @ReleaseBot deploy", "ReleaseBot")).toBe(
      "Check @ReleaseBot deploy",
    );
    expect(hasInlineMention("Check @ReleaseBot, please", "releasebot")).toBe(true);
    expect(hasInlineMention("Check @ReleaseBotExtra", "ReleaseBot")).toBe(false);

    expect(removeInlineMention("Check @ReleaseBot deploy", "ReleaseBot")).toBe("Check deploy");
    expect(removeInlineMention("@NightlyAudit run now", "NightlyAudit")).toBe("run now");

    expect(toggleInlineMention("Run checks", "NightlyAudit")).toEqual({
      text: "Run checks @NightlyAudit ",
      added: true,
    });
    expect(toggleInlineMention("Run checks @NightlyAudit", "NightlyAudit")).toEqual({
      text: "Run checks",
      added: false,
    });

    const quoted = addInlineMention("Run", "Daily Audit");
    expect(quoted).toBe('Run @"Daily Audit" ');
    expect(hasInlineMention(quoted, "Daily Audit")).toBe(true);
    expect(removeInlineMention(quoted, "Daily Audit")).toBe("Run");
  });

  it("applies selected project mentions without duplicating existing inline mentions", () => {
    expect(applyProjectMentions("Check status", ["botvis-core", "web-app"])).toBe(
      "@botvis-core @web-app Check status",
    );
    expect(applyProjectMentions("@botvis-core Check status", ["botvis-core", "web-app"])).toBe(
      "@web-app @botvis-core Check status",
    );
    expect(applyProjectMentions("Check status", ["My App"])).toBe('@"My App" Check status');
    expect(applyProjectMentions("", ["botvis-core"])).toBe("@botvis-core");
    expect(applyProjectMentions("Check status", [])).toBe("Check status");
  });
});
