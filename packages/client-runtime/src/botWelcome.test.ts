import { describe, expect, it } from "vite-plus/test";
import {
  buildBotWelcomeForm,
  hasLegacyBoilerplateChatProfile,
  isLegacyBoilerplateChatIntro,
  isLegacyBoilerplateStarterPrompt,
  resolveBotEmptyWelcomeState,
  sanitizeBotChatIntro,
  sanitizeBotStarterPrompts,
} from "./botWelcome.ts";

describe("botWelcome", () => {
  it("detects and strips legacy developer-centric fallback intros and boilerplate starter prompts", () => {
    expect(
      isLegacyBoilerplateChatIntro(
        "需求收集助手。重点覆盖：你是我专属的助手...关联项目覆盖 gamertagcraft.com、fanyue。",
      ),
    ).toBe(true);
    expect(
      isLegacyBoilerplateChatIntro(
        "Ops helper. Core focus: monitor SSL. Managed projects include web-a, web-b.",
      ),
    ).toBe(true);
    expect(isLegacyBoilerplateChatIntro("帮你整理零散灵感，快速拆成清晰可执行的待办清单。")).toBe(
      false,
    );

    expect(
      isLegacyBoilerplateStarterPrompt({
        label: "梳理「需求收集与任务助手」当前重点事项",
        prompt: "请围绕职责梳理...",
      }),
    ).toBe(true);
    expect(
      isLegacyBoilerplateStarterPrompt({
        label: "排查「需求收集与任务助手」潜在问题与优化项",
        prompt: "请检查风险...",
      }),
    ).toBe(true);
    expect(
      isLegacyBoilerplateStarterPrompt({
        label: "口述一个零散想法帮我理清",
        prompt: "我有一个零散想法...",
      }),
    ).toBe(false);

    expect(
      sanitizeBotChatIntro(
        "个人需求助手。重点覆盖：你是我专属的助手...关联项目覆盖 foo、bar。",
        "帮你整理想法并拆解成清晰待办",
      ),
    ).toBe("帮你整理想法并拆解成清晰待办");

    const prompts = sanitizeBotStarterPrompts([
      { label: "梳理「助手」当前重点事项", prompt: "legacy 1" },
      { label: "拆解零散想法", prompt: "p1" },
      { label: "整理今日待办", prompt: "p2" },
      { label: "复盘本周进度", prompt: "p3" },
      { label: "快速记录灵感", prompt: "p4" },
      { label: "第五条会被截断", prompt: "p5" },
    ]);
    expect(prompts.map((p) => p.label)).toEqual([
      "拆解零散想法",
      "整理今日待办",
      "复盘本周进度",
      "快速记录灵感",
    ]);
  });

  it("offers a separate launcher for running Store apps", () => {
    const state = resolveBotEmptyWelcomeState({
      bot: {
        id: "bot-crm",
        packInstanceId: "pack-1",
        chatIntro: "旧简介",
        starterPrompts: [{ label: "功能一", prompt: "执行功能一" }],
      },
      botSystems: [
        {
          id: "sys-1",
          slug: "crm-app",
          name: "客户管理系统",
          status: "running",
          embeddable: true,
        },
      ],
    });

    expect(state.mode).toBe("store_app_launcher");
    expect(state.embeddedKind).toBeNull();
    expect(state.embeddedSystem?.slug).toBe("crm-app");
    expect(state.showIntroText).toBe(false);
    expect(state.introText).toBeNull();
    expect(state.starterPrompts).toEqual([{ label: "功能一", prompt: "执行功能一" }]);
    expect(state.shouldAutoEnsureChatProfile).toBe(false);

    // When a Store app with a managed system explicitly opts into welcome:form, keep its guided intro
    const guidedStoreState = resolveBotEmptyWelcomeState({
      bot: {
        id: "bot-pinhuo",
        packInstanceId: "pack-2",
        tags: ["welcome:form"],
        chatIntro: "你好，我是拼货台。\n选一项，点「继续」，我会一步步带你做。\n今天想先做什么？",
        starterPrompts: [{ label: "找货选品", prompt: "带我找货选品" }],
      },
      botSystems: [
        {
          id: "sys-2",
          slug: "pinhuo-desk",
          name: "多多铺",
          status: "running",
          embeddable: true,
        },
      ],
    });
    expect(guidedStoreState.mode).toBe("store_app_launcher");
    expect(guidedStoreState.showIntroText).toBe(true);
    const welcomeForm = buildBotWelcomeForm(["welcome:form"], guidedStoreState);
    expect(welcomeForm?.card.title).toBe("今天想先做什么？");
    expect(welcomeForm?.messages).toEqual([
      "你好，我是拼货台。",
      "选一项，点「继续」，我会一步步带你做。",
    ]);

    // Even when Cloud Store omitted chatIntro, welcome:form + starterPrompts still renders a clean guided form
    const noIntroStoreState = resolveBotEmptyWelcomeState({
      bot: {
        id: "bot-taobao",
        packInstanceId: "pack-3",
        tags: ["welcome:form"],
        chatIntro: null,
        starterPrompts: [{ label: "导品或复用共享货源", prompt: "导品或复用共享货源" }],
      },
      botSystems: [
        {
          id: "sys-3",
          slug: "taobao-desk",
          name: "淘进店",
          status: "running",
          embeddable: true,
        },
      ],
    });
    expect(noIntroStoreState.showIntroText).toBe(true);
    const fallbackForm = buildBotWelcomeForm(
      ["welcome:form"],
      noIntroStoreState,
      (_en, zh) => zh,
      "淘进店",
    );
    expect(fallbackForm?.card.title).toBe("今天想先做什么？");
    expect(fallbackForm?.messages[0]).toBe("你好，我是淘进店。");
  });

  it("shows associated app launcher when a Store AI App's system is not yet running", () => {
    const state = resolveBotEmptyWelcomeState({
      bot: {
        id: "bot-crm",
        publisherType: "official",
        starterPrompts: [{ label: "功能一", prompt: "执行功能一" }],
      },
      botSystems: [
        {
          id: "sys-1",
          slug: "crm-app",
          name: "客户管理系统",
          status: "stopped",
          embeddable: true,
        },
      ],
    });

    expect(state.mode).toBe("store_app_launcher");
    expect(state.showIntroText).toBe(false);
    expect(state.starterPrompts).toEqual([{ label: "功能一", prompt: "执行功能一" }]);
    expect(state.systems).toHaveLength(1);
    expect(state.shouldAutoEnsureChatProfile).toBe(false);

    // Also holds when uiSurface declares an embedded_app before systems are loaded (e.g. mobile)
    const declaredOnly = resolveBotEmptyWelcomeState({
      bot: {
        id: "bot-crm-mobile",
        packInstanceId: "pack-2",
        uiSurface: { kind: "embedded_app", embeddedAppSlug: "crm-app" },
        starterPrompts: [{ label: "功能一", prompt: "执行功能一" }],
      },
    });
    expect(declaredOnly.mode).toBe("store_app_launcher");
    expect(declaredOnly.starterPrompts).toEqual([{ label: "功能一", prompt: "执行功能一" }]);
    expect(declaredOnly.shouldAutoEnsureChatProfile).toBe(false);
  });

  it("shows the saved opening question with store quick entries", () => {
    const withEntries = resolveBotEmptyWelcomeState({
      bot: {
        id: "bot-writer",
        publisherType: "developer",
        chatIntro: "你想从哪里开始？",
        starterPrompts: [
          { label: "写公众号标题", prompt: "帮我写 5 个标题" },
          { label: "改写口语脚本", prompt: "帮我改成口语脚本" },
          { label: "生成配图建议", prompt: "给我配图建议" },
        ],
      },
    });
    expect(withEntries.mode).toBe("store_quick_entries");
    expect(withEntries.showIntroText).toBe(true);
    expect(withEntries.introText).toBe("你想从哪里开始？");
    expect(withEntries.starterPrompts).toHaveLength(3);
    expect(withEntries.shouldAutoEnsureChatProfile).toBe(false);

    expect(buildBotWelcomeForm([], withEntries)).toBeNull();
    const form = buildBotWelcomeForm(["welcome:form"], {
      ...withEntries,
      introText: "你好！\n点选即可。\n想做什么？",
    });
    expect(form?.messages).toEqual(["你好！", "点选即可。"]);
    expect(form?.card.title).toBe("想做什么？");
    expect(form?.card.fields[0]?.options?.[1]).toEqual({
      label: "改写口语脚本",
      value: "帮我改成口语脚本",
    });

    const withoutEntries = resolveBotEmptyWelcomeState({
      bot: {
        id: "bot-empty-store",
        publisherType: "developer",
        chatIntro: "纯介绍",
        starterPrompts: [],
      },
    });
    expect(withoutEntries.mode).toBe("store_quick_entries");
    expect(buildBotWelcomeForm(["welcome:form"], withoutEntries)).toBeNull();
    expect(withoutEntries.showIntroText).toBe(false);
    expect(withoutEntries.starterPrompts).toEqual([]);
  });

  it("shows clean plain-language intro and 0-4 starter prompts for user-created local Bots", () => {
    const manualNoPrompts = resolveBotEmptyWelcomeState({
      bot: {
        id: "bot-local-1",
        description: "帮我整理读书笔记",
        chatIntro: "把你看过的书和摘录发给我，我帮你整理成结构化笔记。",
        starterPrompts: [],
      },
    });
    expect(manualNoPrompts.mode).toBe("local_bot");
    expect(manualNoPrompts.showIntroText).toBe(true);
    expect(manualNoPrompts.introText).toBe("把你看过的书和摘录发给我，我帮你整理成结构化笔记。");
    expect(manualNoPrompts.starterPrompts).toEqual([]);
    expect(manualNoPrompts.shouldAutoEnsureChatProfile).toBe(false);

    const legacyLocal = resolveBotEmptyWelcomeState({
      bot: {
        id: "bot-local-legacy",
        description: "个人需求深度提炼助手",
        chatIntro: "个人需求深度提炼助手。重点覆盖：你是我专属的...关联项目覆盖 foo、bar。",
        starterPrompts: [
          { label: "梳理「需求助手」当前重点事项", prompt: "old1" },
          { label: "排查「需求助手」潜在问题与优化项", prompt: "old2" },
        ],
      },
    });
    expect(hasLegacyBoilerplateChatProfile({ chatIntro: "重点覆盖：xxx" })).toBe(true);
    expect(legacyLocal.mode).toBe("local_bot");
    expect(legacyLocal.introText).toBe("个人需求深度提炼助手");
    expect(legacyLocal.starterPrompts).toEqual([]);
    expect(legacyLocal.shouldAutoEnsureChatProfile).toBe(true);
  });
});
