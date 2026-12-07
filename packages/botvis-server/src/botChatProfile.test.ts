import { describe, expect, it } from "vite-plus/test";
import {
  buildBotChatProfileAiPrompt,
  buildFallbackBotChatProfile,
  hasBotChatProfile,
  parseBotChatProfileResponse,
} from "./botChatProfile.ts";

describe("botChatProfile", () => {
  it("builds a localized AI prompt with bot context, skills, and managed projects", () => {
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
    expect(prompt).toContain("Managed Projects: dns-ops");
    expect(prompt).not.toContain("host-thread:hidden-1");
    expect(prompt).toContain("starterPrompts");
  });

  it("parses fenced JSON, raw JSON, and embedded JSON responses into 2 starter prompts", () => {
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
            label: "多余的第三条会被截断",
            prompt: "第三条提示词",
          },
        ],
      }),
      "```",
    ].join("\n");

    const parsed = parseBotChatProfileResponse(fenced);
    expect(parsed).not.toBeNull();
    expect(parsed?.chatIntro).toBe("帮你统一管理域名资产、DNS 解析记录与 SSL 证书续期提醒。");
    expect(parsed?.starterPrompts).toHaveLength(2);
    expect(parsed?.starterPrompts[0]?.label).toBe("检查即将到期域名与证书");
    expect(parsed?.starterPrompts[1]?.label).toBe("排查 DNS 解析配置问题");
  });

  it("rejects incomplete AI responses with fewer than 2 valid starter prompts", () => {
    expect(
      parseBotChatProfileResponse(
        JSON.stringify({
          chatIntro: "Only one prompt",
          starterPrompts: [{ label: "One", prompt: "Do one thing" }],
        }),
      ),
    ).toBeNull();
    expect(parseBotChatProfileResponse("not json at all")).toBeNull();
  });

  it("builds a bot-specific fallback profile and detects completeness", () => {
    const fallback = buildFallbackBotChatProfile(
      {
        name: "我的域名",
        description: "负责域名资产盘点、DNS 解析排查与证书到期提醒。",
      },
      "zh",
    );

    expect(fallback.chatIntro).toBe("负责域名资产盘点、DNS 解析排查与证书到期提醒。");
    expect(fallback.starterPrompts).toHaveLength(2);
    expect(fallback.starterPrompts[0]?.label).toContain("我的域名");
    expect(hasBotChatProfile(fallback)).toBe(true);
    expect(hasBotChatProfile({ chatIntro: null, starterPrompts: [] })).toBe(false);
  });
});
