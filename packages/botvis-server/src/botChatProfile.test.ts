import { describe, expect, it } from "vite-plus/test";
import {
  buildBotChatProfileAiPrompt,
  buildFallbackBotChatProfile,
  hasBotChatProfile,
  hasBotResponsibilityChanged,
  hasBotResponsibilityPatchChanged,
  hasLegacyFallbackChatProfile,
  parseBotChatProfileResponse,
} from "./botChatProfile.ts";

describe("botChatProfile", () => {
  it("builds a user-friendly localized AI prompt without leaking managed project lists", () => {
    const prompt = buildBotChatProfileAiPrompt({
      bot: {
        name: "我的域名",
        description: "管理个人域名、DNS 解析和 SSL 证书续期",
        instructions: "优先检查 Cloudflare DNS 与证书到期时间",
        customRoleLabel: "域名运维",
        capabilities: ["dns", "ssl"],
        tags: ["infra", "host-thread:hidden-1"],
      },
      skills: [{ name: "DNS Audit", description: "Check A/CNAME records" }],
      managedProjects: [{ name: "dns-ops", kind: "infra" }],
      preferredLocale: "zh",
    });

    expect(prompt).toContain("Bot Name: 我的域名");
    expect(prompt).toContain("Role Label: 域名运维");
    expect(prompt).toContain("DNS Audit (Check A/CNAME records)");
    expect(prompt).not.toContain("Managed Projects:");
    expect(prompt).not.toContain("dns-ops");
    expect(prompt).not.toContain("host-thread:hidden-1");
    expect(prompt).toContain("1-2 句");
    expect(prompt).toContain("2-4");
    expect(prompt).toContain("starterPrompts");
  });

  it("parses fenced JSON, raw JSON, and embedded JSON responses into up to 4 starter prompts", () => {
    const fenced = [
      "Here is the profile:",
      "```json",
      JSON.stringify({
        chatIntro: "帮你统一管理域名资产、DNS 解析记录与 SSL 证书续期提醒。",
        starterPrompts: [
          {
            label: "检查即将到期域名与证书",
            prompt: "帮我检查名下所有域名的到期时间和 SSL 证书状态，列出 30 天内需要续期的清单。",
          },
          {
            label: "排查 DNS 解析配置问题",
            prompt: "帮我核对主域名及常用子域名的 DNS 解析记录，检查是否存在冲突或配置遗漏。",
          },
          {
            label: "查询新域名注册建议",
            prompt: "帮我构思 5 个简短好记的品牌域名。",
          },
          {
            label: "整理域名续费账单",
            prompt: "汇总我名下域名的年度续费成本。",
          },
          {
            label: "多余的第五条会被截断",
            prompt: "第五条提示词",
          },
        ],
      }),
      "```",
    ].join("\n");

    const parsed = parseBotChatProfileResponse(fenced);
    expect(parsed).not.toBeNull();
    expect(parsed?.chatIntro).toBe("帮你统一管理域名资产、DNS 解析记录与 SSL 证书续期提醒。");
    expect(parsed?.starterPrompts).toHaveLength(4);
    expect(parsed?.starterPrompts[0]?.label).toBe("检查即将到期域名与证书");
    expect(parsed?.starterPrompts[3]?.label).toBe("整理域名续费账单");
  });

  it("rejects empty, malformed, or legacy boilerplate AI responses", () => {
    expect(
      parseBotChatProfileResponse(
        JSON.stringify({
          chatIntro: "Only intro without prompts",
          starterPrompts: [],
        }),
      ),
    ).toBeNull();
    expect(
      parseBotChatProfileResponse(
        JSON.stringify({
          chatIntro: "个人助手。重点覆盖：系统指令...关联项目覆盖 foo、bar。",
          starterPrompts: [{ label: "梳理「助手」当前重点事项", prompt: "old" }],
        }),
      ),
    ).toBeNull();
    expect(parseBotChatProfileResponse("not json at all")).toBeNull();
  });

  it("builds a clean plain-language fallback without instructions dump, project names, or boilerplate prompts", () => {
    const briefFallback = buildFallbackBotChatProfile(
      {
        name: "需求收集与任务助手",
        description: "帮你整理零散想法并拆解成清晰待办",
        instructions: "你是我专属的个人需求收集与任务拆解助手，接下来我会口述...",
        capabilities: ["planning"],
      },
      "zh",
      {
        skills: [{ name: "Task Split" }],
        managedProjects: [{ name: "gamertagcraft.com", kind: "app" }],
      },
    );

    expect(briefFallback.chatIntro).toBe("帮你整理零散想法并拆解成清晰待办。");
    expect(briefFallback.chatIntro).not.toContain("重点覆盖：");
    expect(briefFallback.chatIntro).not.toContain("关联项目覆盖");
    expect(briefFallback.chatIntro).not.toContain("gamertagcraft.com");
    expect(briefFallback.starterPrompts).toEqual([]);
    expect(hasBotChatProfile(briefFallback)).toBe(true);
    expect(hasBotChatProfile({ chatIntro: null, starterPrompts: [] })).toBe(false);
    expect(
      hasBotChatProfile({
        chatIntro: "需求助手。重点覆盖：指令...关联项目覆盖 foo。",
        starterPrompts: [{ label: "梳理「需求助手」当前重点事项", prompt: "old" }],
      }),
    ).toBe(false);
    expect(
      hasLegacyFallbackChatProfile({
        chatIntro: "需求助手。关联项目覆盖 foo。",
      }),
    ).toBe(true);
  });

  it("produces clean localized user-centric fallback copy for the built-in default Bot", () => {
    const defaultBot = {
      id: "bot-default",
      name: "Botvis",
      description:
        "Your self-growing personal Bot across managed projects. Edit its instructions, scope, or create more Bots anytime.",
      instructions:
        "You are a self-growing personal Agent independent of any single repository. Chat freely without requiring a project binding.",
    };

    const zhProfile = buildFallbackBotChatProfile(defaultBot, "zh");
    expect(zhProfile.chatIntro).toContain("个人总控助手 Botvis");
    expect(zhProfile.chatIntro).not.toContain("Your self-growing");
    expect(zhProfile.chatIntro).not.toContain("重点覆盖：");
    expect(zhProfile.starterPrompts.map((p) => p.label)).toEqual([
      "配置专属智能体",
      "搭建业务系统或客服助手",
    ]);

    const enProfile = buildFallbackBotChatProfile(defaultBot, "en");
    expect(enProfile.chatIntro).toContain("personal AI assistant");
    expect(enProfile.chatIntro).not.toContain("Core focus:");
    expect(enProfile.starterPrompts).toHaveLength(2);
  });

  it("detects responsibility changes while ignoring non-responsibility fields", () => {
    const base = {
      name: "服务器监控",
      description: "Linux 服务器与 CDN/SSL 巡检",
      instructions: "检查 CPU 与磁盘占用",
      customRoleLabel: "SRE",
      role: "worker" as const,
      capabilities: ["linux", "ssl"],
      tags: ["ops", "host-thread:t1"],
      skillIds: ["skill-1"],
      projectScope: { mode: "all" as const },
    };

    expect(
      hasBotResponsibilityChanged(base, {
        ...base,
        tags: ["ops", "host-thread:t2"],
      }),
    ).toBe(false);
    expect(
      hasBotResponsibilityPatchChanged(base, { description: "  Linux 服务器与 CDN/SSL 巡检  " }),
    ).toBe(false);
    expect(
      hasBotResponsibilityPatchChanged(base, {
        instructions: "新增数据库慢查询与告警巡检",
      }),
    ).toBe(true);
    expect(
      hasBotResponsibilityPatchChanged(base, {
        projectScope: { mode: "explicit", projectIds: ["proj-1"] },
      }),
    ).toBe(true);
  });
});
