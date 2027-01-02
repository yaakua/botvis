import { describe, expect, it } from "vite-plus/test";
import {
  buildDefaultStoreSlotBindings,
  canDirectApplyBotPackUpdate,
  countStoreUpdates,
  filterStoreAppVersions,
  resolveStoreAppUpdate,
  isStoreAppListing,
  refreshStoreUpdates,
  syncStoreUpdates,
  getStoreUpdateCount,
  hasBotStoreUpdate,
  getBotStoreUpdateInfo,
  normalizeStoreAppRef,
  resolveStoreAppBarModel,
  subscribeStoreUpdates,
  describeStoreSlotBindingSummary,
  extractCloudListingDetailMeta,
  filterStoreCatalogItems,
  getPendingStoreUpdates,
  findMatchingInstalledStorePack,
  formatStoreLocalesLabel,
  isBotStoreAuthRequiredError,
  matchesStoreLocale,
  normalizeCloudListingToStoreItem,
  normalizeStoreLocale,
  normalizeStoreSingleLineText,
  normalizeStoreTextNewlines,
  parseStoreOverviewBlocks,
  pickDefaultStoreSlotCandidate,
  pickRecommendedStoreApps,
  requiresBotvisAccountLoginForStoreInstall,
  resolveStoreItemInstallState,
  resolveStorePublisherType,
  resolveStoreTemplateCategory,
  type CloudStoreListingLike,
  type StoreItemInstallState,
} from "./botStore.ts";

function makeListing(overrides: Partial<CloudStoreListingLike> = {}): CloudStoreListingLike {
  return {
    id: "botlst_1",
    slug: "video-studio",
    authorName: "Botvis Official",
    name: "全平台视频制作专家",
    customRoleLabel: "视频制作与质检",
    avatar: "video",
    category: "media",
    kind: "single",
    description: "覆盖实录教程与短剧软广的视频制作 Bot。",
    overview: "内置安全区验收标准。",
    latestVersion: "1.2.0",
    status: "published",
    publisherType: "official",
    protectionMode: "store_protected",
    templatePayload: {},
    installCount: 42,
    isOwner: false,
    updatedAt: "2026-12-26T00:00:00.000Z",
    ...overrides,
  };
}

describe("botStore shared catalog logic", () => {
  it("normalizes locales and formats bilingual locale labels", () => {
    expect(normalizeStoreLocale("zh_CN")).toBe("zh");
    expect(normalizeStoreLocale("en-US")).toBe("en");
    expect(normalizeStoreLocale("pt_BR")).toBe("pt-BR");
    expect(matchesStoreLocale(["zh", "en"], "en-US")).toBe(true);
    expect(matchesStoreLocale(["zh"], "en")).toBe(false);
    expect(formatStoreLocalesLabel(["zh", "en"], "zh")).toBe("中 / 英");
    expect(formatStoreLocalesLabel(["en"], "en")).toBe("English Only");
  });

  it("filters catalog items consistently across category, publisher, locale, and search query", () => {
    const mediaOfficial = normalizeCloudListingToStoreItem(makeListing(), "zh");
    const devCluster = normalizeCloudListingToStoreItem(
      makeListing({
        id: "botlst_2",
        slug: "ecom-suite",
        authorName: "Indie Dev",
        name: "E-Commerce Ops Suite",
        customRoleLabel: "Commerce Suite",
        category: "ecommerce",
        kind: "cluster",
        description: "English-only store operations suite.",
        publisherType: "developer",
        manifest: {
          schemaVersion: 2,
          supportedLocales: ["en"],
          bots: [
            { logicalKey: "a", name: "Listing Writer", role: "Writer" },
            { logicalKey: "b", name: "Visual Designer", role: "Designer" },
          ],
          tags: ["shopify", "amazon"],
        },
      }),
      "zh",
    );

    const items = [mediaOfficial, devCluster];

    expect(
      filterStoreCatalogItems(items, {
        category: "all",
        publisherFilter: "all",
        localeScope: "current",
        activeLocale: "zh",
        query: "",
      }).map((x) => x.storeSlug),
    ).toEqual(["video-studio"]);

    expect(
      filterStoreCatalogItems(items, {
        category: "clusters",
        publisherFilter: "developer",
        localeScope: "all",
        activeLocale: "zh",
        query: "shopify",
      }).map((x) => x.storeSlug),
    ).toEqual(["ecom-suite"]);

    // updatesOnly shows only updatable apps and bypasses the default current-language scope
    expect(
      filterStoreCatalogItems(items, {
        category: "all",
        publisherFilter: "all",
        localeScope: "current",
        activeLocale: "zh",
        query: "",
        updatesOnly: true,
        hasUpdate: (item) => item.storeSlug === "ecom-suite",
      }).map((x) => x.storeSlug),
    ).toEqual(["ecom-suite"]);

    expect(
      filterStoreCatalogItems(items, {
        category: "media",
        publisherFilter: "all",
        localeScope: "current",
        activeLocale: "zh",
        query: "",
        updatesOnly: true,
        hasUpdate: (item) => item.storeSlug === "ecom-suite",
      }),
    ).toEqual([]);

    expect(resolveStorePublisherType(devCluster)).toBe("developer");
    expect(resolveStoreTemplateCategory(devCluster)).toBe("ecommerce");
  });

  it("matches non-detached installed packs by slug or listingId and extracts detail metadata", () => {
    const item = normalizeCloudListingToStoreItem(
      makeListing({
        manifest: {
          schemaVersion: 2,
          os: ["darwin", "linux"],
          recommendedModelTier: "coding",
          skills: [{ name: "qa-check", description: "Checks safe zones" }],
          schedules: [{ name: "Daily Digest", cron: "0 9 * * *", timezone: "Asia/Shanghai" }],
        },
      }),
      "zh",
    );

    const matched = findMatchingInstalledStorePack(item, [
      {
        packInstanceId: "dev:video-studio",
        slug: "video-studio",
        listingId: "botlst_1",
        version: "0.0.0-dev",
        detached: false,
      },
      {
        packInstanceId: "p-dev-channel",
        slug: "video-studio",
        listingId: "botlst_1",
        version: "0.0.1",
        detached: false,
        installChannel: "dev_local",
      },
      {
        packInstanceId: "p-detached",
        slug: "video-studio",
        listingId: "botlst_1",
        version: "1.0.0",
        detached: true,
      },
      {
        packInstanceId: "p-active",
        slug: "video-studio",
        listingId: "botlst_1",
        version: "1.1.0",
        detached: false,
      },
    ]);
    expect(matched?.packInstanceId).toBe("p-active");

    const catalog = {
      items: [makeListing(), makeListing({ id: "other", slug: "other" })],
      localLinks: [
        { role: "installed", slug: "video-studio", version: "1.0.0" },
        { role: "published", slug: "other", version: "1.0.0" },
      ],
      remoteError: null,
    };
    expect(countStoreUpdates(catalog, [])).toBe(1);
    expect(countStoreUpdates(catalog, [matched!])).toBe(1);
    expect(countStoreUpdates(catalog, [{ ...matched!, version: "1.10.0" }])).toBe(0);
    expect(countStoreUpdates(catalog, [{ ...matched!, version: "1.2.0" }])).toBe(0);
    expect(countStoreUpdates(catalog, [{ ...matched!, detached: true }])).toBe(0);
    expect(
      countStoreUpdates({ ...catalog, localLinks: [] }, [{ ...matched!, detached: true }]),
    ).toBe(0);
    expect(
      countStoreUpdates({ ...catalog, items: [makeListing({ status: "pending_review" })] }, []),
    ).toBe(0);

    // Unified install & direct-update state resolution for PC and mobile
    const legacyLink = {
      botId: "bot_legacy_1",
      role: "installed",
      slug: "video-studio",
      version: "1.0.0",
    };
    const packUpdateState = resolveStoreItemInstallState({
      item,
      installedPacks: [matched!],
      installedCloudLink: legacyLink,
    });
    expect(packUpdateState.hasUpdate).toBe(true);
    expect(packUpdateState.installedVersion).toBe("1.1.0");
    expect(packUpdateState.updateTarget).toEqual({ kind: "pack", pack: matched! });

    const legacyUpdateState = resolveStoreItemInstallState({
      item,
      installedPacks: [],
      installedCloudLink: legacyLink,
    });
    expect(legacyUpdateState.hasUpdate).toBe(true);
    expect(legacyUpdateState.installedVersion).toBe("1.0.0");
    expect(legacyUpdateState.updateTarget).toEqual({
      kind: "legacy_link",
      slug: "video-studio",
      botId: "bot_legacy_1",
    });

    const detachedState = resolveStoreItemInstallState({
      item,
      installedPacks: [{ ...matched!, detached: true }],
      installedCloudLink: legacyLink,
    });
    expect(detachedState.isDetached).toBe(true);
    expect(detachedState.hasUpdate).toBe(false);
    expect(detachedState.updateTarget).toBeNull();
    expect(
      getPendingStoreUpdates(
        [{ id: "pack" }, { id: "detached" }, { id: "legacy" }, { id: "new" }],
        new Map<string, StoreItemInstallState>([
          ["legacy", legacyUpdateState],
          ["pack", packUpdateState],
          ["detached", detachedState],
        ]),
      ),
    ).toEqual([
      { item: { id: "pack" }, installedVersion: "1.1.0" },
      { item: { id: "legacy" }, installedVersion: "1.0.0" },
    ]);

    // Direct-apply gating for Bot Pack update plans
    expect(
      canDirectApplyBotPackUpdate(
        {
          detached: false,
          conflicts: [],
          structuralChanges: { requiresExplicitConfirm: false },
          targetManifest: { dataModels: [{ id: "m1" }] },
        },
        [{ id: "m1" }],
      ),
    ).toBe(true);
    expect(
      canDirectApplyBotPackUpdate({
        detached: false,
        conflicts: [{ id: "c1" }],
        structuralChanges: { requiresExplicitConfirm: false },
      }),
    ).toBe(false);
    expect(
      canDirectApplyBotPackUpdate({
        detached: false,
        conflicts: [],
        structuralChanges: { requiresExplicitConfirm: true },
      }),
    ).toBe(false);
    expect(
      canDirectApplyBotPackUpdate(
        {
          detached: false,
          conflicts: [],
          structuralChanges: { requiresExplicitConfirm: false },
          targetManifest: { dataModels: [{ id: "m2" }] },
        },
        [{ id: "m1" }],
      ),
    ).toBe(false);

    const meta = extractCloudListingDetailMeta(
      makeListing({
        manifest: {
          schemaVersion: 2,
          os: ["darwin", "linux"],
          recommendedModelTier: "coding",
          skills: [{ name: "qa-check", description: "Checks safe zones" }],
        },
      }),
    );
    expect(meta?.os).toEqual(["darwin", "linux"]);
    expect(meta?.recommendedModelTier).toBe("coding");
    expect(meta?.skills).toHaveLength(1);
  });

  it("picks published recommended store apps prioritizing locale, official source, and installs without fabricating items", () => {
    expect(pickRecommendedStoreApps([], { locale: "zh", limit: 3 })).toEqual([]);

    const listings = [
      makeListing({
        id: "botlst_dev_high",
        slug: "dev-popular",
        name: "Developer Popular",
        publisherType: "developer",
        installCount: 500,
        manifest: { supportedLocales: ["zh", "en"] },
      }),
      makeListing({
        id: "botlst_off_low",
        slug: "official-starter",
        name: "Official Starter",
        publisherType: "official",
        installCount: 10,
        manifest: { supportedLocales: ["zh", "en"] },
      }),
      makeListing({
        id: "botlst_off_high",
        slug: "official-top",
        name: "Official Top",
        publisherType: "official",
        installCount: 120,
        manifest: { supportedLocales: ["zh"] },
      }),
      makeListing({
        id: "botlst_en_only",
        slug: "english-only",
        name: "English Only Official",
        publisherType: "official",
        installCount: 999,
        manifest: { supportedLocales: ["en"] },
      }),
      makeListing({
        id: "botlst_unpublished",
        slug: "hidden-draft",
        name: "Hidden Draft",
        status: "unpublished",
        installCount: 1000,
      }),
    ];

    expect(
      pickRecommendedStoreApps(listings, {
        locale: "zh",
        limit: 3,
      }).map((item) => item.storeSlug),
    ).toEqual(["official-top", "official-starter", "dev-popular"]);

    expect(
      pickRecommendedStoreApps(listings, {
        locale: "zh",
        limit: 2,
        excludeSlugs: ["official-top"],
      }).map((item) => item.storeSlug),
    ).toEqual(["official-starter", "dev-popular"]);
  });

  it("gates cloud store installs behind Botvis account login while allowing local file imports", () => {
    expect(
      requiresBotvisAccountLoginForStoreInstall({
        source: "cloud",
        storeSlug: "video-studio",
        accountConnected: false,
      }),
    ).toBe(true);
    expect(
      requiresBotvisAccountLoginForStoreInstall({
        source: "cloud",
        storeSlug: "video-studio",
        accountConnected: true,
      }),
    ).toBe(false);
    expect(
      requiresBotvisAccountLoginForStoreInstall({
        source: "file",
        storeSlug: null,
        accountConnected: false,
      }),
    ).toBe(false);

    expect(isBotStoreAuthRequiredError({ status: 401, code: "NOT_AUTHENTICATED" })).toBe(true);
    expect(
      isBotStoreAuthRequiredError(new Error("下载安装应用商店中的应用需先登录 Botvis 账号")),
    ).toBe(true);
    expect(isBotStoreAuthRequiredError(new Error("Network timeout"))).toBe(false);
  });

  it("prioritizes exact local and official gateway over fuzzy same-domain MCP replacements", () => {
    const imageSlotWithGatewayAndFuzzyMcp = {
      slotKey: "image.generate",
      required: false,
      recommendedCandidateId: "gateway:image.generate",
      candidates: [
        {
          source: "gateway",
          id: "gateway:image.generate",
          label: "Botvis 官方连接器 (Admin)",
          compatibility: "exact" as const,
        },
        {
          source: "mcp",
          id: "mcp:forma",
          label: "forma (Claude Code / Codex)",
          compatibility: "same_domain" as const,
        },
      ],
    };

    const imageSlotWithByok = {
      slotKey: "image.generate",
      required: false,
      recommendedCandidateId: "byok:image.generate",
      candidates: [
        {
          source: "byok",
          id: "byok:image.generate",
          label: "本机 BYOK (flux)",
          compatibility: "exact" as const,
        },
        ...imageSlotWithGatewayAndFuzzyMcp.candidates,
      ],
    };

    const exactMcpSlot = {
      slotKey: "mcp.pah",
      required: false,
      recommendedCandidateId: "gateway:mcp.pah",
      candidates: [
        {
          source: "gateway",
          id: "gateway:mcp.pah",
          label: "Botvis 官方连接器",
          compatibility: "exact" as const,
        },
        {
          source: "mcp",
          id: "mcp:pah",
          label: "pah (Claude Code)",
          compatibility: "exact" as const,
        },
      ],
    };

    const offlineSameDomainSlot = {
      slotKey: "audio.tts",
      required: false,
      recommendedCandidateId: "mcp:minimax",
      candidates: [
        {
          source: "mcp",
          id: "mcp:minimax",
          label: "MiniMax (Claude Code)",
          compatibility: "same_domain" as const,
        },
      ],
    };

    const offlineLegacyImageSlot = {
      slotKey: "slot_image_gen",
      required: false,
      recommendedCandidateId: null,
      candidates: [
        {
          source: "mcp",
          id: "mcp:forma",
          label: "forma (Claude Code / Codex)",
          compatibility: "same_domain" as const,
        },
      ],
    };

    const customMcpSameDomainOnlySlot = {
      slotKey: "mcp.custom_search",
      required: false,
      recommendedCandidateId: null,
      candidates: [
        {
          source: "mcp",
          id: "mcp:other_search",
          label: "other-search (Codex)",
          compatibility: "same_domain" as const,
        },
      ],
    };

    const crossDomainOnlySlot = {
      slotKey: "mcp.video_tool",
      required: false,
      recommendedCandidateId: null,
      candidates: [
        {
          source: "mcp",
          id: "mcp:imgto-link",
          label: "imgto-link",
          compatibility: "cross_domain" as const,
        },
      ],
    };

    expect(pickDefaultStoreSlotCandidate(imageSlotWithGatewayAndFuzzyMcp)?.id).toBe(
      "gateway:image.generate",
    );
    expect(pickDefaultStoreSlotCandidate(imageSlotWithByok)?.id).toBe("byok:image.generate");
    expect(pickDefaultStoreSlotCandidate(exactMcpSlot)?.id).toBe("mcp:pah");
    expect(pickDefaultStoreSlotCandidate(offlineSameDomainSlot)).toBeNull();
    expect(pickDefaultStoreSlotCandidate(customMcpSameDomainOnlySlot)).toBeNull();
    expect(pickDefaultStoreSlotCandidate(crossDomainOnlySlot)).toBeNull();

    const defaults = buildDefaultStoreSlotBindings(
      [
        imageSlotWithGatewayAndFuzzyMcp,
        exactMcpSlot,
        offlineSameDomainSlot,
        offlineLegacyImageSlot,
        customMcpSameDomainOnlySlot,
        crossDomainOnlySlot,
      ],
      "zh",
    );
    expect(defaults["image.generate"]).toMatchObject({
      mode: "official_gateway",
      targetId: "gateway:image.generate",
    });
    expect(defaults["mcp.pah"]).toMatchObject({
      mode: "reused_local",
      targetId: "mcp:pah",
    });
    // Standard Botvis capability (canonical or legacy slot_* key) defaults to official_gateway even before login, never fuzzy same-domain MCP
    expect(defaults["audio.tts"]).toMatchObject({
      mode: "official_gateway",
      targetId: "gateway:audio.tts",
    });
    expect(defaults["slot_image_gen"]).toMatchObject({
      mode: "official_gateway",
      targetId: "gateway:image.generate",
    });
    expect(defaults["mcp.custom_search"]).toMatchObject({
      mode: "deferred_lazy",
    });
    expect(defaults["mcp.video_tool"]).toMatchObject({
      mode: "deferred_lazy",
    });

    expect(
      describeStoreSlotBindingSummary(
        imageSlotWithGatewayAndFuzzyMcp,
        defaults["image.generate"],
        "zh",
      ),
    ).toMatchObject({
      sourceTag: "官方默认",
      primaryLabel: "Botvis 官方连接器 (Admin)",
      isSameDomainFallback: false,
    });
    expect(
      describeStoreSlotBindingSummary(
        imageSlotWithByok,
        {
          slotKey: "image.generate",
          mode: "reused_local",
          targetSource: "byok",
          targetId: "byok:image.generate",
          targetLabel: "本机 BYOK (flux)",
        },
        "zh",
      ),
    ).toMatchObject({
      sourceTag: "本机 BYOK",
      primaryLabel: "flux",
    });
    expect(
      describeStoreSlotBindingSummary(
        offlineSameDomainSlot,
        {
          slotKey: "audio.tts",
          mode: "reused_local",
          targetSource: "mcp",
          targetId: "mcp:minimax",
          targetLabel: "MiniMax (Claude Code)",
        },
        "zh",
      ),
    ).toMatchObject({
      sourceTag: "同类 MCP 替代",
      primaryLabel: "MiniMax (Claude Code)",
      isSameDomainFallback: true,
    });
    expect(
      describeStoreSlotBindingSummary(crossDomainOnlySlot, defaults["mcp.video_tool"], "zh"),
    ).toMatchObject({
      sourceTag: "延迟绑定",
      isDeferred: true,
    });
  });
});

it("keeps completed store updates ahead of a stale foreground check", async () => {
  const id = "store-update-test";
  const catalog = {
    items: [makeListing()],
    localLinks: [{ botId: "legacy", role: "installed", slug: "video-studio", version: "1.0.0" }],
    remoteError: null,
  };
  const request = refreshStoreUpdates(id, async () => [catalog, []]);
  syncStoreUpdates(id, { ...catalog, localLinks: [] }, []);
  await request;
  expect(getStoreUpdateCount(id)).toBe(0);
  syncStoreUpdates(id, catalog, []);
  expect(getStoreUpdateCount(id)).toBe(1);
  expect(getStoreUpdateCount("other-host")).toBe(0);
  expect(hasBotStoreUpdate(id, "legacy")).toBe(true);
  expect(hasBotStoreUpdate("other-host", "legacy")).toBe(false);
  const seen: boolean[] = [];
  const unsubscribe = subscribeStoreUpdates(() => seen.push(hasBotStoreUpdate(id, "member")));
  try {
    syncStoreUpdates(id, catalog, [
      {
        packInstanceId: "pack",
        slug: "video-studio",
        listingId: "botlst_1",
        version: "1.1.0",
        detached: false,
        memberMap: { main: { botId: "member" }, old: { botId: "removed", upstreamRemoved: true } },
      },
    ]);
    expect(getStoreUpdateCount(id)).toBe(1);
    expect(seen).toEqual([true]);
    expect(hasBotStoreUpdate(id, "removed")).toBe(false);
    expect(hasBotStoreUpdate(id, "legacy")).toBe(false);
  } finally {
    unsubscribe();
  }
  syncStoreUpdates(id, { ...catalog, localLinks: [] }, []);
  expect(getStoreUpdateCount(id)).toBe(0);
  expect(hasBotStoreUpdate(id, "member")).toBe(false);
});

describe("store apps in chat", () => {
  const app = { listingId: "studio", slug: "studio", version: "1.0.9", role: "published" as const };
  const old = { id: "old", name: "Studio", storeApp: app };
  const current = { ...old, id: "new", storeApp: { ...app, version: "1.0.10" } };

  it("shows the latest linked release while retaining independent bots, other roles and members", () => {
    const others = [
      { id: "local", name: "Studio" },
      { ...old, id: "download", storeApp: { ...app, role: "installed" as const } },
      { ...old, id: "member", storeApp: { ...app, memberKey: "editor" } },
      { ...old, id: "other", storeApp: { ...app, listingId: "other" } },
      { ...old, id: "detached", storeApp: { ...app, detached: true } },
    ];
    expect(filterStoreAppVersions([current, old, ...others])).toEqual([current, ...others]);
    expect(filterStoreAppVersions([old, current])).toEqual([current]);
    expect(filterStoreAppVersions([old, { ...current, enabled: false }])).toContain(old);
    expect(filterStoreAppVersions([{ ...old, running: 1 }, current])).toHaveLength(2);
  });

  it("checks the published listing and never reports a failed check as current", () => {
    const listing = makeListing({ id: "studio", latestVersion: "1.0.10", status: "published" });
    expect(isStoreAppListing({ ...app, version: "" }, listing)).toBe(true);
    expect(isStoreAppListing({ ...app, listingId: "", slug: listing.slug }, listing)).toBe(true);
    expect(isStoreAppListing({ ...app, slug: listing.slug }, { ...listing, id: "other" })).toBe(
      false,
    );
    expect(isStoreAppListing(app, { ...listing, status: "archived" })).toBe(false);
    expect(resolveStoreAppUpdate(app, listing)).toBe("available");
    expect(resolveStoreAppUpdate(current.storeApp, listing)).toBe("current");
    expect(resolveStoreAppUpdate(app, null)).toBe("unknown");
    expect(resolveStoreAppUpdate(app, { ...listing, id: "other" })).toBe("unknown");
    expect(resolveStoreAppUpdate(app, { ...listing, status: "draft" })).toBe("unknown");
    expect(resolveStoreAppUpdate({ ...app, detached: true }, listing)).toBe("detached");
  });

  it("normalizes legacy storeApp refs and resolves per-bot update info and conversation bar models", async () => {
    expect(
      normalizeStoreAppRef({ role: "installed", listingId: null, slug: "duoduopu", version: null }),
    ).toEqual({
      role: "installed",
      listingId: "",
      slug: "duoduopu",
      version: "",
      title: undefined,
      memberKey: undefined,
      detached: false,
    });

    const hostId = "store-bar-test";
    const listingV2 = makeListing({
      id: "botlst_ddp",
      slug: "duoduopu",
      name: "多多铺套件",
      latestVersion: "1.2.0",
      publisherType: "official",
    });
    syncStoreUpdates(
      hostId,
      {
        items: [listingV2],
        localLinks: [],
        remoteError: null,
      },
      [
        {
          packInstanceId: "pack_ddp_1",
          slug: "duoduopu",
          listingId: "botlst_ddp",
          version: "1.0.3",
          detached: false,
          memberMap: { main: { botId: "bot-ddp" } },
        },
      ],
    );

    const cached = getBotStoreUpdateInfo(hostId, "bot-ddp");
    expect(cached).toMatchObject({
      botId: "bot-ddp",
      listingId: "botlst_ddp",
      slug: "duoduopu",
      installedVersion: "1.0.3",
      latestVersion: "1.2.0",
      hasUpdate: true,
      detached: false,
      packInstanceId: "pack_ddp_1",
      publisherType: "official",
    });

    const barModel = resolveStoreAppBarModel({
      bot: {
        id: "bot-ddp",
        name: "多多铺",
        tags: ["store:duoduopu"],
        protectionMode: "store_protected",
      },
      cachedUpdate: cached,
    });
    expect(barModel).toMatchObject({
      appTitle: "多多铺套件",
      showAppTitle: true,
      slug: "duoduopu",
      listingId: "botlst_ddp",
      installedVersion: "v1.0.3",
      latestVersion: "v1.2.0",
      updateState: "available",
      packInstanceId: "pack_ddp_1",
      publisherType: "official",
      isProtected: true,
      canUpdate: true,
    });
    expect(barModel.storeAppRef).toMatchObject({
      role: "installed",
      listingId: "botlst_ddp",
      slug: "duoduopu",
      version: "1.0.3",
    });

    let loadCalls = 0;
    await refreshStoreUpdates(hostId, async () => {
      loadCalls += 1;
      return [{ items: [listingV2], localLinks: [], remoteError: null }, []];
    });
    expect(loadCalls).toBe(0);

    const forced = await refreshStoreUpdates(
      hostId,
      async () => {
        loadCalls += 1;
        return [
          { items: [listingV2], localLinks: [], remoteError: null },
          [
            {
              packInstanceId: "pack_ddp_1",
              slug: "duoduopu",
              listingId: "botlst_ddp",
              version: "1.2.0",
              detached: false,
              memberMap: { main: { botId: "bot-ddp" } },
            },
          ],
        ];
      },
      { force: true },
    );
    expect(forced).toBe(true);
    expect(loadCalls).toBe(1);
    const updatedInfo = getBotStoreUpdateInfo(hostId, "bot-ddp");
    expect(updatedInfo?.hasUpdate).toBe(false);
    expect(
      resolveStoreAppBarModel({
        bot: { id: "bot-ddp", name: "多多铺" },
        cachedUpdate: updatedInfo,
      }),
    ).toMatchObject({
      installedVersion: "v1.2.0",
      latestVersion: "v1.2.0",
      updateState: "current",
      canUpdate: false,
    });
  });
});

describe("store overview formatting", () => {
  it("decodes literal escaped newlines and splits paragraphs and bullet points cleanly", () => {
    const raw =
      "第一段简介。\\n\\n- 省时：自动改写文案\\n• 省钱：同款素材跨店复用\\r\\n\\n第三段总结。";
    expect(normalizeStoreTextNewlines(raw)).toBe(
      "第一段简介。\n\n- 省时：自动改写文案\n• 省钱：同款素材跨店复用\n\n第三段总结。",
    );
    expect(parseStoreOverviewBlocks(raw)).toEqual([
      { key: "paragraph:第一段简介。", kind: "paragraph", text: "第一段简介。" },
      { key: "bullet:省时：自动改写文案", kind: "bullet", text: "省时：自动改写文案" },
      { key: "bullet:省钱：同款素材跨店复用", kind: "bullet", text: "省钱：同款素材跨店复用" },
      { key: "paragraph:第三段总结。", kind: "paragraph", text: "第三段总结。" },
    ]);
    expect(normalizeStoreSingleLineText("第一句。\\n第二句。\n第三句。")).toBe(
      "第一句。 第二句。 第三句。",
    );
  });

  it("normalizes literal escaped newlines during cloud listing normalization", () => {
    const item = normalizeCloudListingToStoreItem(
      makeListing({
        description: "简洁介绍。\\n适合店家使用。",
        overview: "第一段。\\n第二段。",
      }),
      "zh",
    );
    expect(item.description).toBe("简洁介绍。 适合店家使用。");
    expect(item.overview).toBe("第一段。\n第二段。");
  });
});
