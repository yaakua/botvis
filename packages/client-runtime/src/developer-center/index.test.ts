import { describe, expect, it } from "vite-plus/test";
import {
  buildDeveloperSidebarTree,
  canAccessDeveloperCenter,
  collectDeveloperDirectoryBotIds,
  loadInstalledDevBot,
  formatMetricPercent,
  formatMetricRatio,
  getAvailableIssueTransitions,
  getControlledIssueTitle,
  prepareDeveloperDailyTrend,
  resolveDeveloperAppForBot,
  resolveReceiptDisplayStatus,
  resolveVisibleSidebarGroupsForDeveloperDirectory,
} from "./index.ts";

describe("client-runtime developer-center helpers", () => {
  it("waits for the installed primary Bot when the first roster still contains only the source", async () => {
    const source = { id: "source" };
    const primary = { id: "dev-main" };
    const rosters = [[source], [source, { id: "dev-secondary" }, primary]];
    const result = await loadInstalledDevBot(primary.id, async () => rosters.shift() ?? []);
    expect(result?.bot).toBe(primary);
    expect(result?.bots).toContain(primary);
    expect(await loadInstalledDevBot(primary.id, async () => [source])).toBeNull();
  });

  it("formats ratios with null zero denominators", () => {
    expect(formatMetricRatio({ numerator: 0, denominator: 0, ratio: null }, "暂无数据")).toBe(
      "暂无数据",
    );
    expect(formatMetricRatio({ numerator: 3, denominator: 4, ratio: 0.75 }, "No data")).toBe(
      "75.0% (3/4)",
    );
    expect(formatMetricPercent({ numerator: 1, denominator: 2, ratio: 0.5 }, "-")).toBe("50.0%");
  });

  it("clamps daily trend to app publish day and sorts descending (newest first)", () => {
    const daily = [
      { dayUtc: "2026-12-29", newInstalls: 0 },
      { dayUtc: "2026-12-30", newInstalls: 0 },
      { dayUtc: "2026-12-31", newInstalls: 1 },
      { dayUtc: "2027-01-01", newInstalls: 2 },
      { dayUtc: "2027-01-02", newInstalls: 3 },
    ];
    expect(
      prepareDeveloperDailyTrend(daily, "2026-12-31T01:38:46.099Z").map((d) => d.dayUtc),
    ).toEqual(["2027-01-02", "2027-01-01", "2026-12-31"]);
    expect(prepareDeveloperDailyTrend(daily, null).map((d) => d.dayUtc)).toEqual([
      "2027-01-02",
      "2027-01-01",
      "2026-12-31",
      "2026-12-30",
      "2026-12-29",
    ]);
  });

  it("maps controlled issue titles and valid transitions", () => {
    expect(getControlledIssueTitle("DEPENDENCY_MISSING", "mcp_tool", "dependency", "zh")).toBe(
      "工具：缺少运行依赖",
    );
    expect(
      getControlledIssueTitle("SYSTEM_CRASH_EXIT", "managed_system", "managed_system", "en"),
    ).toBe("System: Managed system exited unexpectedly");
    expect(getAvailableIssueTransitions("open")).toEqual(["investigating", "resolved", "ignored"]);
    expect(getAvailableIssueTransitions("resolved")).toEqual(["open"]);
  });

  it("distinguishes receipt reverse states", () => {
    const base = {
      status: "open" as const,
      resolvedVersion: null,
      latestStoreVersion: "1.1.0",
      detailExpired: false,
      receiptExpiresAt: "2027-03-01T00:00:00Z",
      withdrawnAt: null,
      syncError: null,
    };
    const now = Date.parse("2026-12-26T00:00:00Z");
    expect(resolveReceiptDisplayStatus(base, now)).toBe("submitted");
    expect(resolveReceiptDisplayStatus({ ...base, withdrawnAt: "2026-12-25T00:00:00Z" }, now)).toBe(
      "withdrawn",
    );
    expect(
      resolveReceiptDisplayStatus({ ...base, receiptExpiresAt: "2026-12-25T00:00:00Z" }, now),
    ).toBe("receipt_expired");
    expect(resolveReceiptDisplayStatus({ ...base, detailExpired: true }, now)).toBe(
      "detail_expired",
    );
    expect(resolveReceiptDisplayStatus({ ...base, syncError: "network" }, now)).toBe("sync_error");
    expect(
      resolveReceiptDisplayStatus({ ...base, status: "resolved", resolvedVersion: "1.1.0" }, now),
    ).toBe("resolved_update_available");
  });

  it("gates developer center access by account role, nested user role, or owned listings", () => {
    expect(canAccessDeveloperCenter(null, [])).toBe(false);
    expect(canAccessDeveloperCenter({ connected: false, role: "developer" }, [])).toBe(false);
    expect(canAccessDeveloperCenter({ connected: true, role: "user" }, [])).toBe(false);
    expect(canAccessDeveloperCenter({ connected: true, role: "developer" }, [])).toBe(true);
    expect(canAccessDeveloperCenter({ connected: true, role: "admin" }, [])).toBe(true);
    expect(canAccessDeveloperCenter({ connected: true, user: { role: "developer" } }, [])).toBe(
      true,
    );
    expect(canAccessDeveloperCenter({ connected: true, user: { isAdmin: true } }, [])).toBe(true);
    expect(
      canAccessDeveloperCenter({ connected: true, role: "user" }, [{ role: "published" }]),
    ).toBe(true);
    expect(
      canAccessDeveloperCenter({ connected: true, role: "user" }, [], [{ isOwner: true }]),
    ).toBe(true);
  });

  it("builds a 2-level developer sidebar tree separating development apps and test environments", () => {
    const bots = [
      { id: "bot-default", name: "Botvis" },
      { id: "bot-dev-alpha", name: "Alpha Source", avatar: "alpha.png" },
      {
        id: "dev_alpha_main",
        name: "Alpha (DEV)",
        appInstallChannel: "dev_local",
        devSourceSlug: "alpha-app",
        devBuildVersion: "1.2.0-dev",
      },
      {
        id: "bot-store-alpha",
        name: "Alpha Store",
        protectionMode: "store_protected",
        packInstanceId: "store:alpha-app",
      },
      { id: "bot-personal", name: "Personal Helper" },
    ];

    const tree = buildDeveloperSidebarTree({
      accountState: { connected: true, role: "developer" },
      overviewApps: [
        {
          listingId: "lst-alpha",
          slug: "alpha-app",
          name: "Alpha Studio",
          latestVersion: "1.1.0",
          unresolvedIssues: 2,
          activeInstances: 10,
        },
        {
          listingId: "lst-beta",
          slug: "beta-app",
          name: "Beta Cloud Only",
          latestVersion: "0.9.0",
          unresolvedIssues: 0,
        },
      ],
      workspaces: [
        {
          slug: "alpha-app",
          listingId: "lst-alpha",
          linked: true,
          linkedBotIds: ["bot-dev-alpha"],
          latestVersion: "1.1.0",
          git: { dirtyFileCount: 3, branch: "main" },
        },
      ],
      sandboxes: [
        {
          id: "sbx-fresh",
          profileId: "fresh-1",
          label: "Fresh Sandbox",
          mode: "fresh",
          status: "stopped",
          sideloadedSlugs: [],
        },
        {
          id: "sbx-persist",
          profileId: "persistent-default",
          label: "Persistent Sandbox",
          mode: "persistent",
          status: "running",
          sideloadedSlugs: ["alpha-app"],
        },
      ],
      localStoreLinks: [
        { botId: "bot-store-alpha", listingId: "lst-alpha", slug: "alpha-app", role: "installed" },
      ],
      bots,
    });

    expect(tree.visible).toBe(true);
    expect(tree.devApps.map((app) => [app.slug, app.linked, app.linkedBotId])).toEqual([
      ["alpha-app", true, "bot-dev-alpha"],
      ["beta-app", false, null],
    ]);
    expect(tree.devApps[0]?.dirtyFileCount).toBe(3);
    expect(tree.linkedDevBotIds.has("bot-dev-alpha")).toBe(true);
    expect(tree.linkedDevBotIds.has("bot-personal")).toBe(false);

    expect(tree.testSandboxes.map((s) => s.id)).toEqual(["sbx-persist", "sbx-fresh"]);
    expect(tree.runningSandboxCount).toBe(1);

    expect(tree.testBots.map((entry) => [entry.bot.id, entry.channel, entry.slug])).toEqual([
      ["dev_alpha_main", "dev_local", "alpha-app"],
      ["bot-store-alpha", "store_prod", "alpha-app"],
    ]);

    const resolved = resolveDeveloperAppForBot({ botId: "bot-dev-alpha", tree });
    expect(resolved?.slug).toBe("alpha-app");
    expect(resolved?.listingId).toBe("lst-alpha");
    expect(resolveDeveloperAppForBot({ botId: "bot-personal", tree })).toBeNull();
  });

  it("hides the developer directory for non-developer users", () => {
    const tree = buildDeveloperSidebarTree({
      accountState: { connected: true, role: "user" },
      bots: [{ id: "bot-default", name: "Botvis" }],
    });
    expect(tree.visible).toBe(false);
    expect(tree.devApps).toEqual([]);
    expect(collectDeveloperDirectoryBotIds(tree).size).toBe(0);
  });

  it("collects developer directory bot IDs and hides only groups completely superseded by them", () => {
    const tree = {
      visible: true,
      linkedDevBotIds: new Set(["bot-dev-1", "bot-dev-2"]),
      testBotIds: new Set(["bot-test-1"]),
    };
    const devIds = collectDeveloperDirectoryBotIds(tree);
    expect([...devIds].sort()).toEqual(["bot-dev-1", "bot-dev-2", "bot-test-1"]);

    const groups = [
      { id: "grp-self-apps", name: "自研应用", parentId: null },
      { id: "grp-mixed", name: "产品研发", parentId: null },
      { id: "grp-new-empty", name: "新建分组", parentId: null },
      { id: "grp-parent-superseded", name: "旧自研目录", parentId: null },
      { id: "grp-child-dev-only", name: "测试子组", parentId: "grp-parent-superseded" },
      { id: "grp-parent-kept", name: "综合目录", parentId: null },
      { id: "grp-child-normal", name: "日常助手", parentId: "grp-parent-kept" },
    ] as const;

    const bots = [
      { id: "bot-dev-1" },
      { id: "bot-dev-2" },
      { id: "bot-test-1" },
      { id: "bot-normal-1" },
      { id: "bot-normal-2" },
    ];

    const result = resolveVisibleSidebarGroupsForDeveloperDirectory({
      groups,
      botGroupById: {
        "bot-dev-1": "grp-self-apps",
        "bot-dev-2": "grp-mixed",
        "bot-normal-1": "grp-mixed",
        "bot-test-1": "grp-child-dev-only",
        "bot-normal-2": "grp-child-normal",
      },
      bots,
      developerBotIds: devIds,
      pinnedBotIds: new Set(["bot-dev-1"]),
    });

    expect([...result.hiddenGroupIds].sort()).toEqual([
      "grp-child-dev-only",
      "grp-parent-superseded",
      "grp-self-apps",
    ]);
    expect(result.visibleGroups.map((g) => g.id)).toEqual([
      "grp-mixed",
      "grp-new-empty",
      "grp-parent-kept",
      "grp-child-normal",
    ]);
  });
});
