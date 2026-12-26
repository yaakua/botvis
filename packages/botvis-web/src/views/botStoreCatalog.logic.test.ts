import type { CloudBotStoreListing } from "@botvis/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  cloudListingToBotTemplate,
  extractCloudListingDetailMeta,
  formatStoreLocalesLabel,
  matchesStoreLocale,
  normalizeStoreLocale,
  resolveStoreTemplateCategory,
} from "./botStoreCatalog.logic.ts";

function makeCloudListing(overrides: Partial<CloudBotStoreListing> = {}): CloudBotStoreListing {
  return {
    id: "botlst_test_1",
    slug: "video-production-studio",
    authorUserId: "usr_admin",
    authorName: "欧阳葵",
    name: "全平台视频制作专家",
    customRoleLabel: "视频制作与质检",
    avatar: "video",
    category: "media",
    kind: "single",
    description: "覆盖产品实录教程、数字人触控笔短片与 POV 剧情软广的全链路视频制作 Bot。",
    overview: "内置 5 套实操技能与安全区验收标准。",
    latestVersion: "1.0.0",
    status: "published",
    publisherType: "official",
    protectionMode: "store_protected",
    templatePayload: {},
    installCount: 0,
    isOwner: true,
    createdAt: "2026-12-24T00:00:00.000Z",
    updatedAt: "2026-12-24T00:00:00.000Z",
    ...overrides,
  };
}

describe("botStoreCatalog.logic", () => {
  it("hydrates clusterMembers, capability slots, skills highlights, and tags from redacted listing.manifest", () => {
    const listing = makeCloudListing({
      slug: "media-cluster",
      kind: "cluster",
      manifest: {
        schemaVersion: 2,
        kind: "cluster",
        bots: [
          {
            logicalKey: "analyst",
            name: "Hook Analyst",
            role: "爆款拆解师",
            avatar: "search",
            instructions: "",
            starterPrompts: ["分析这条视频的前三秒钩子"],
            skills: [
              {
                name: "platform-safezone-qa",
                description: "全平台播放安全区与红绿遮挡层视觉验收",
                content: "",
              },
            ],
            capabilitySlots: ["slot_video_parse"],
          },
          {
            logicalKey: "director",
            name: "Storyboard Director",
            role: "分镜视觉导演",
            avatar: "sparkles",
            instructions: "",
            capabilitySlots: ["slot_image_gen"],
          },
        ],
        topology: {
          mode: "pipeline",
          edges: [
            {
              from: "analyst",
              to: "director",
              description: "输出节奏拆解与分镜表",
            },
          ],
        },
        capabilitySlots: [
          {
            key: "slot_video_parse",
            capability: "video.parse",
            label: "Video Parser",
            required: true,
          },
          {
            key: "slot_image_gen",
            capability: "image.generate",
            label: "Image Gen",
            required: true,
          },
        ],
        tags: ["video", "media", "4k"],
      },
    });

    const tpl = cloudListingToBotTemplate(listing, "zh");
    expect(tpl.kind).toBe("cluster");
    expect(tpl.clusterMembers).toHaveLength(2);
    expect(tpl.clusterMembers?.[0]?.roleLabel).toBe("爆款拆解师");
    expect(tpl.clusterMembers?.[0]?.handoffTo).toBe("输出节奏拆解与分镜表");
    expect(tpl.clusterMembers?.[0]?.linkedCapabilities).toEqual(["video.parse"]);
    expect(tpl.linkedCapabilities).toEqual(["video.parse", "image.generate"]);
    expect(tpl.capabilityDetails?.map((c) => c.code)).toEqual(["video.parse", "image.generate"]);
    expect(tpl.suggestedTags).toEqual(["video", "media", "4k"]);
    expect(tpl.highlights).toContain("platform-safezone-qa：全平台播放安全区与红绿遮挡层视觉验收");
    expect(tpl.starterPrompts?.[0]?.prompt).toBe("分析这条视频的前三秒钩子");
  });

  it("resolves bilingual en/zh titles, descriptions, demo chapters, and capability labels based on active locale", () => {
    const listing = makeCloudListing({
      manifest: {
        schemaVersion: 2,
        kind: "single",
        bots: [
          { logicalKey: "video_producer", name: "全平台视频制作专家", role: "视频制作与质检" },
        ],
        capabilitySlots: [
          {
            key: "slot_image_gen",
            capability: "image.generate",
            label: "封面生图",
            required: false,
            description: "生成封面与关键帧",
          },
        ],
        demoVideo: {
          url: "",
          posterUrl: "/media/desktop/botvis-desktop-hub.webp",
          durationSec: 115,
          chapters: [
            { title: "① 真实录屏", startSec: 0, summary: "中文摘要", capability: "video.parse" },
          ],
        },
        i18n: {
          en: {
            name: "All-Platform Video Production Studio",
            customRoleLabel: "Video Production & QC",
            description: "End-to-end 4K video production Bot.",
            overview: "Full English overview.",
            highlights: ["Real 4K screen recording"],
            demoVideo: {
              title: "Full 4K Production Walkthrough",
              chapters: [
                {
                  title: "1. Real Screen Recording",
                  startSec: 0,
                  summary: "Record real workflows without static slides.",
                  capability: "video.parse",
                },
              ],
            },
            capabilityLabels: {
              slot_image_gen: {
                label: "Cover & Keyframe Image Gen",
                description: "Generate editorial covers and keyframes.",
              },
            },
          },
          zh: {
            name: "全平台视频制作专家",
            customRoleLabel: "视频制作与质检",
            description: "全链路 4K 视频制作 Bot。",
            overview: "完整中文介绍。",
            highlights: ["4K 真实录屏"],
            demoVideo: {
              title: "4K 全链路视频制作流程演示",
              chapters: [
                {
                  title: "① 真实录屏与选题拆解",
                  startSec: 0,
                  summary: "录制真实连续操作，严禁静图冒充。",
                  capability: "video.parse",
                },
              ],
            },
            capabilityLabels: {
              slot_image_gen: {
                label: "封面底图与关键帧生图",
                description: "生成封面底图与 3D 讲解员关键帧。",
              },
            },
          },
        },
      },
    });

    const enTpl = cloudListingToBotTemplate(listing, "en");
    expect(enTpl.name).toBe("All-Platform Video Production Studio");
    expect(enTpl.customRoleLabel).toBe("Video Production & QC");
    expect(enTpl.description).toBe("End-to-end 4K video production Bot.");
    expect(enTpl.availableLocales).toEqual(["en", "zh"]);
    expect(enTpl.demoVideo?.chapters?.[0]?.title).toBe("1. Real Screen Recording");
    expect(enTpl.capabilityDetails?.[0]?.label).toBe("Cover & Keyframe Image Gen");
    expect(enTpl.searchKeywords).toContain("全平台视频制作专家");

    const zhTpl = cloudListingToBotTemplate(listing, "zh");
    expect(zhTpl.name).toBe("全平台视频制作专家");
    expect(zhTpl.customRoleLabel).toBe("视频制作与质检");
    expect(zhTpl.demoVideo?.chapters?.[0]?.title).toBe("① 真实录屏与选题拆解");
    expect(zhTpl.capabilityDetails?.[0]?.label).toBe("封面底图与关键帧生图");
    expect(zhTpl.searchKeywords).toContain("All-Platform Video Production Studio");
  });

  it("classifies media and general categories accurately without lumping them into engineering", () => {
    expect(resolveStoreTemplateCategory({ id: "cloud:video-studio", category: "media" })).toBe(
      "media",
    );
    expect(resolveStoreTemplateCategory({ id: "cloud:general-helper", category: "general" })).toBe(
      "general",
    );
    expect(resolveStoreTemplateCategory({ id: "cloud:ecom-pack", category: "ecommerce" })).toBe(
      "ecommerce",
    );
    expect(resolveStoreTemplateCategory({ id: "cloud:dev-pack", category: "engineering" })).toBe(
      "engineering",
    );
  });

  it("extracts bundled skills, schedules, quick commands, knowledge seeds, security audit, and topology for the detail modal", () => {
    const listing = makeCloudListing({
      os: ["darwin", "win32", "linux"],
      recommendedModelTier: "reasoning",
      securityBadge: "official",
      securityAudit: {
        riskLevel: "low",
        badge: "official",
        summary: "Passed automated static security audit with no findings.",
        scannedAt: "2026-12-24T00:00:00.000Z",
        findings: [],
      },
      manifest: {
        schemaVersion: 2,
        kind: "single",
        bots: [
          {
            logicalKey: "video_producer",
            name: "全平台视频制作专家",
            role: "视频制作与质检",
            avatar: "video",
            recommendedModelTier: "reasoning",
            defaultPermissionMode: "approval_required",
            skills: [
              {
                name: "real-screen-recording-sop",
                path: "SKILL.md",
                description: "真实录屏与 1:1 零畸变标准",
                content: "",
              },
            ],
            knowledgeSeeds: [
              {
                title: "视频制作 6 项硬质检门槛",
                topics: ["video", "quality"],
                recallMode: "always",
              },
            ],
            quickCommands: [
              {
                label: "校验视频编码 (ffprobe)",
                command: "ffprobe ./output/final.mp4",
                targetLogicalKey: "video_producer",
              },
            ],
            webhooks: [
              {
                logicalKey: "wh_new_topic",
                name: "新选题入队 Webhook",
                concurrency: "queue",
                description: "外部推送新选题自动进入排产队列",
              },
            ],
            connectorRefs: ["pah-mcp"],
          },
        ],
        topology: { mode: "single", coordinatorKey: "video_producer", edges: [] },
        permissions: {
          connectors: [
            {
              id: "feishu_bitable",
              provider: "feishu",
              name: "Feishu Bitable",
              required: false,
              scopes: ["bitable:app"],
              description: "Sync assets to Bitable",
            },
          ],
        },
        embeddedSystems: [
          {
            slug: "asset-board",
            name: "素材看板系统",
            stack: "golden",
            distributionMode: "managed_prebuilt",
            permissions: {
              schemaName: "app_asset_board",
              healthPath: "/health",
              mcpPath: "/mcp",
              lanExposed: false,
            },
          },
        ],
        exposedApis: [
          {
            name: "提交视频渲染任务",
            method: "POST",
            path: "/api/v1/render-jobs",
            protocol: "HTTP",
            auth: "API Key",
            description: "外部系统触发自动出片任务",
          },
        ],
        schedules: [
          {
            name: "视频数据复盘与实验结案",
            cron: "0 13 * * 1,4",
            timezone: "Asia/Shanghai",
            pausedByDefault: true,
            targetLogicalKey: "video_producer",
          },
        ],
        quickCommands: [],
      },
    });

    const meta = extractCloudListingDetailMeta(listing);
    expect(meta).not.toBeNull();
    expect(meta?.os).toEqual(["darwin", "win32", "linux"]);
    expect(meta?.recommendedModelTier).toBe("reasoning");
    expect(meta?.securityAudit.riskLevel).toBe("low");
    expect(meta?.members[0]?.isCoordinator).toBe(true);
    expect(meta?.skills[0]?.name).toBe("real-screen-recording-sop");
    expect(meta?.schedules[0]?.cron).toBe("0 13 * * 1,4");
    expect(meta?.quickCommands[0]?.label).toBe("校验视频编码 (ffprobe)");
    expect(meta?.knowledgeSeeds[0]?.title).toBe("视频制作 6 项硬质检门槛");
    expect(meta?.connectors.map((c) => c.id)).toEqual(["feishu_bitable", "pah-mcp"]);
    expect(meta?.embeddedSystems[0]?.slug).toBe("asset-board");
    expect(meta?.webhooks[0]?.logicalKey).toBe("wh_new_topic");
    expect(meta?.exposedApis.map((a) => a.path)).toContain("/api/v1/render-jobs");
    expect(meta?.exposedApis.map((a) => a.path)).toContain(
      "/api/extensions/botvis.core/apps/asset-board/mcp",
    );
  });

  it("filters single-language and multi-language apps against the active software locale", () => {
    expect(normalizeStoreLocale("zh-CN")).toBe("zh");
    expect(normalizeStoreLocale("en-US")).toBe("en");
    expect(normalizeStoreLocale("pt_BR")).toBe("pt-BR");

    const cnOnlyListing = makeCloudListing({
      slug: "xhs-china-tool",
      name: "小红书爆文助手",
      description: "专为中国市场打造的小红书运营 AI 应用。",
      manifest: {
        schemaVersion: 2,
        kind: "single",
        supportedLocales: ["zh"],
        bots: [{ logicalKey: "main", name: "小红书爆文助手", role: "运营专家" }],
        i18n: {
          zh: {
            name: "小红书爆文助手",
            description: "专为中国市场打造的小红书运营 AI 应用。",
          },
        },
      },
    });
    const cnOnlyTpl = cloudListingToBotTemplate(cnOnlyListing, "en");
    expect(cnOnlyTpl.availableLocales).toEqual(["zh"]);
    expect(matchesStoreLocale(cnOnlyTpl.availableLocales, "zh")).toBe(true);
    expect(matchesStoreLocale(cnOnlyTpl.availableLocales, "zh-CN")).toBe(true);
    expect(matchesStoreLocale(cnOnlyTpl.availableLocales, "en")).toBe(false);
    expect(formatStoreLocalesLabel(cnOnlyTpl.availableLocales, "zh")).toBe("仅中文");
    expect(formatStoreLocalesLabel(cnOnlyTpl.availableLocales, "en")).toBe("Chinese Only");

    expect(formatStoreLocalesLabel(["zh", "en"], "zh")).toBe("中 / 英");
    expect(formatStoreLocalesLabel(["zh", "en"], "en")).toBe("EN / ZH");
    expect(formatStoreLocalesLabel(["zh", "en", "ja"], "zh")).toBe("3 种语言");
  });
});
