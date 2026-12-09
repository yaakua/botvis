import { describe, expect, it } from "vite-plus/test";
import {
  buildBotChatProfileAiPrompt,
  buildFallbackBotChatProfile,
  hasBotChatProfile,
  hasBotResponsibilityChanged,
  hasBotResponsibilityPatchChanged,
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
    expect(prompt).toContain("2-3 句");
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

  it("builds a detailed multi-sentence fallback profile with scope details and detects completeness", () => {
    const briefFallback = buildFallbackBotChatProfile(
      {
        name: "服务器监控",
        description: "Linux 服务器与 CDN/SSL 巡检",
      },
      "zh",
    );

    expect(briefFallback.chatIntro).toContain("Linux 服务器与 CDN/SSL 巡检。");
    expect(briefFallback.chatIntro.length).toBeGreaterThan(30);
    expect(briefFallback.starterPrompts).toHaveLength(2);
    expect(briefFallback.starterPrompts[0]?.label).toContain("服务器监控");
    expect(hasBotChatProfile(briefFallback)).toBe(true);
    expect(hasBotChatProfile({ chatIntro: null, starterPrompts: [] })).toBe(false);

    const richFallback = buildFallbackBotChatProfile(
      {
        name: "我的域名",
        description: "负责域名资产盘点、DNS 解析排查与证书到期提醒",
        instructions: "优先核对 Cloudflare DNS 记录并提前 30 天预警 SSL 续期",
        capabilities: ["dns", "ssl"],
      },
      "zh",
      {
        skills: [{ name: "DNS Audit" }],
        managedProjects: [{ name: "dns-ops", kind: "infra" }],
      },
    );

    expect(richFallback.chatIntro).toContain("负责域名资产盘点、DNS 解析排查与证书到期提醒。");
    expect(richFallback.chatIntro).toContain("重点覆盖：优先核对 Cloudflare DNS 记录");
    expect(richFallback.chatIntro).toContain("DNS Audit");
    expect(richFallback.chatIntro).toContain("dns-ops");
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
    expect(hasBotResponsibilityPatchChanged(base, { description: "  Linux 服务器与 CDN/SSL 巡检  " })).toBe(
      false,
    );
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
