export type BotStorePromptMode = "publish" | "update";

export interface BotStorePromptBotRef {
  readonly id: string;
  readonly name: string;
}

export interface BotStorePromptListingRef {
  readonly slug: string;
  readonly name: string;
  readonly latestVersion: string;
  readonly pendingVersion?: string | null | undefined;
}

export interface BuildBotStorePromptInput {
  readonly recommendedModelHint?: string | undefined;
  readonly mode: BotStorePromptMode;
  readonly locale: "zh" | "en";
  readonly selectedBots: ReadonlyArray<BotStorePromptBotRef>;
  readonly targetLocales?: ReadonlyArray<string> | undefined;
  readonly targetListing?: BotStorePromptListingRef | null | undefined;
  readonly publisherMode?:
    | "official_direct"
    | "review_required"
    | "developer_role_required"
    | "not_signed_in"
    | undefined;
}

function describeTargetLocales(
  targetLocales: ReadonlyArray<string> | undefined,
  uiLocale: "zh" | "en",
): { readonly label: string; readonly instruction: string } {
  const normalized = [
    ...new Set((targetLocales ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean)),
  ];
  if (normalized.length === 1 && normalized[0] === "zh") {
    return uiLocale === "zh"
      ? {
          label: "仅中文（中国市场，supportedLocales: ['zh']）",
          instruction:
            "本次仅面向中文/中国市场发布单语言应用（设置 `supportedLocales: ['zh']`，只填写 `i18n.zh` 中文名称、角色、简介、亮点与开箱示例，无需强制生成英文文案）。",
        }
      : {
          label: "Chinese only (China market, supportedLocales: ['zh'])",
          instruction:
            "Publish as a single-language Chinese app (`supportedLocales: ['zh']`, populate `i18n.zh` only; English copy is not required).",
        };
  }
  if (normalized.length === 1 && normalized[0] === "en") {
    return uiLocale === "zh"
      ? {
          label: "仅英文（海外市场，supportedLocales: ['en']）",
          instruction:
            "本次仅面向英文/海外市场发布单语言应用（设置 `supportedLocales: ['en']`，只填写 `i18n.en` 英文名称、角色、简介、亮点与开箱示例，无需强制生成中文文案）。",
        }
      : {
          label: "English only (Global English market, supportedLocales: ['en'])",
          instruction:
            "Publish as a single-language English app (`supportedLocales: ['en']`, populate `i18n.en` only; Chinese copy is not required).",
        };
  }
  if (
    normalized.length > 0 &&
    !(normalized.length === 2 && normalized.includes("zh") && normalized.includes("en"))
  ) {
    const joined = normalized.join(", ");
    return uiLocale === "zh"
      ? {
          label: `指定语言（supportedLocales: ${JSON.stringify(normalized)}）`,
          instruction: `按指定语言列表（${joined}）设置 \`supportedLocales\` 并为每种语言生成对应的 \`i18n\` 名称、角色、简介、亮点与开箱示例。`,
        }
      : {
          label: `Custom languages (supportedLocales: ${JSON.stringify(normalized)})`,
          instruction: `Set \`supportedLocales\` to ${JSON.stringify(normalized)} and provide localized \`i18n\` copy for each listed language.`,
        };
  }
  return uiLocale === "zh"
    ? {
        label: "中英文双语（全球市场，supportedLocales: ['zh', 'en']）",
        instruction:
          "按中英文双语发布（设置 `supportedLocales: ['zh', 'en']`），自动生成完整的中英文双语名称、角色、简介、核心亮点、开箱对话示例和流程步骤表。",
      }
    : {
        label: "Bilingual EN/ZH (Global market, supportedLocales: ['zh', 'en'])",
        instruction:
          "Publish as bilingual EN/ZH (`supportedLocales: ['zh', 'en']`) with complete EN and ZH name, role, description, overview, highlights, starter prompts, and walkthrough chapters.",
      };
}

function buildStoreStandardLines(locale: "zh" | "en"): ReadonlyArray<string> {
  if (locale === "zh") {
    return [
      "",
      "【AI 应用商店上架与视觉规范（请严格遵守）】",
      "- 应用命名与口吻：像 App Store 独立软件一样起名，中文名称 2–6 字朗朗上口（如「影匠」），英文名 1–2 词简洁有力；副标题 8–16 字说清核心定位；中文文案统一称「AI 应用 / 应用 / 套件」，避免生硬出现「Bot / 机器人」。",
      "- 用户价值优先文案：站在目标用户/店家视角写简介和详情，优先讲能省什么时间、省什么钱、少踩什么坑、为什么省心，而不是平铺直叙罗列功能清单；面向普通用户或店家时尽量避免技术术语（如网关密钥、图床编码、Token、快照同步等）；详情分段并合理使用 `- ` 要点列表，严禁输出字面量 `\\n`。",
      "- 应用图标：优先设计简洁高对比、圆角方形友好（128×128，无细碎文字）的专属 SVG 图标，或选用高辨识度内置图标。",
      "- 低密度高清头图（推荐 1600×640，2.5:1 横幅，JPEG/WebP 约 150–250 KB）：严禁在图里塞密密麻麻的小字或缩得很小的整屏截图！左侧只放 2 行超大主标语 + 1 行短副标，右侧放局部放大的高清核心能力特写（如核心成片/操作面板/时间轴局部），左上角和右下角留白避让角标。",
      "- 图文分工：具体卖点拆成 3–4 条精炼纯文本写入 `highlights`（每条 ≤24 字，不带英文 skill 前缀），由卡片直接用清晰 HTML 文本展示，不重复堆进头图。",
      "- 语言与市场匹配：严格按目标市场设置 `supportedLocales` 与 `i18n`（仅中国市场选 `['zh']`，仅海外选 `['en']`，全球多语言选 `['zh', 'en']` 等），商店将按用户当前软件语言自动筛选展示。",
    ];
  }
  return [
    "",
    "[AI App Store Listing & Visual Standard (Follow Strictly)]",
    "- App Store Naming & Tone: Use a short, memorable brand name (EN: 1–2 words like 'ClipCraft'; ZH: 2–6 chars) plus a crisp subtitle (3–6 words). Keep user-facing copy product-oriented ('AI App / Suite') instead of raw technical jargon.",
    "- Benefit-First Copywriting: Write `description`, `overview`, and `highlights` from the target user's perspective, leading with concrete benefits, time/cost savings, and peace of mind rather than a dry feature dump. Avoid engineering jargon for non-technical users, and format `overview` with short paragraphs and `- ` bullet points using real newlines (never literal `\\n`).",
    "- App Icon: Prefer a bold, high-contrast, squircle-friendly SVG icon (128×128, centered symbol, zero tiny text) or a clear built-in icon.",
    "- Low-Density HD Local Close-Up Banner (recommended 1600×640, 2.5:1, compressed JPEG/WebP ~150–250 KB): NEVER cram dense tiny text or a shrunk full-window screenshot into the banner. Left 45%: at most 2 giant headline lines + 1 short subline; Right 55%: a zoomed-in HD local close-up showing the single core capability. Leave breathing room in top-left and bottom-right corners for storefront badges.",
    "- Text vs Visual Separation: Put 3–4 concise capability bullets into `highlights` (plain text, no internal kebab-case prefixes) so the card renders them as crisp native HTML text below the banner.",
    "- Language & Market Targeting: Set `supportedLocales` and `i18n` strictly to the target market (`['zh']`, `['en']`, or `['zh', 'en']`, etc.). The AI App Store filters listings by the user's active app language by default.",
  ];
}

export function buildBotStoreAssistantPrompt(input: BuildBotStorePromptInput): string {
  const { mode, locale, selectedBots, targetListing, targetLocales } = input;
  const isCluster = selectedBots.length > 1;
  const localeScope = describeTargetLocales(targetLocales, locale);
  const standardLines = [
    locale === "zh"
      ? input.recommendedModelHint
        ? `发布方已选定 Botvis 默认模型。调用 botvis_store_prepare_pack 时传入 recommendedModelHint=${JSON.stringify(input.recommendedModelHint)}。`
        : "请从 botvis_store_status 的 botvisModels 中让我选择默认模型，作为 recommendedModelHint。"
      : input.recommendedModelHint
        ? `Use the publisher's selected Botvis model in botvis_store_prepare_pack: recommendedModelHint=${JSON.stringify(input.recommendedModelHint)}.`
        : "Ask me to select recommendedModelHint from botvis_store_status.botvisModels.",
    ...buildStoreStandardLines(locale),
  ];
  const botSummary =
    selectedBots.length > 0 ? selectedBots.map((b) => `${b.name} (${b.id})`).join("、") : "";
  const botSummaryEn =
    selectedBots.length > 0 ? selectedBots.map((b) => `${b.name} (${b.id})`).join(", ") : "";

  if (mode === "update") {
    if (locale === "zh") {
      const targetLine = targetListing
        ? `目标已上架商城包：${targetListing.name}（slug: ${targetListing.slug}，当前线上版本 v${targetListing.latestVersion}${targetListing.pendingVersion ? `，待审核版本 v${targetListing.pendingVersion}` : ""}）。`
        : "请先列出我已上架的云端 AI 应用，让我选择要更新版本的一个。";
      const localLine = botSummary
        ? `关联的本地自建应用：${botSummary}。`
        : "请自动匹配关联的本地自建应用（如未关联请列出本地可上架应用让我选择）。";
      return [
        "请帮我自动化完成 Botvis AI 应用商店的「版本更新与提审」。",
        targetLine,
        localLine,
        `目标发布语言：${localeScope.label}。`,
        "",
        "请直接调用内置商城工具（先读 `botvis_store_publish_guide` 和 `botvis_store_status`），并按以下流程带我完成：",
        "1. 调用 `botvis_store_inspect_bot` 对比本地最新配置与线上当前版本的差异（指令、Skills、定时任务、快捷指令、能力槽位），自动给出 SemVer 版本号建议（patch/minor/major）和更新日志草稿。",
        `2. ${localeScope.instruction} 头图/截图按需刷新（演示视频非必须；如需更新头图，请按下方 1600×640 低密度局部高清特写规范制作并通过内置 R2 或 ImgTo.link 托管，也可仅保留纯文本流程说明）。`,
        "3. 用交互式确认卡把变更摘要、拟定版本号、更新日志与发布语言发我一键确认。",
        "4. 我确认后自动执行隐私脱敏与安全预检（`botvis_store_prepare_pack`），无阻塞项后直接提交新版（`botvis_store_submit`），最后反馈审核状态和商城链接。",
        ...standardLines,
      ].join("\n");
    }

    const targetLine = targetListing
      ? `Target published AI App listing: ${targetListing.name} (slug: ${targetListing.slug}, live v${targetListing.latestVersion}${targetListing.pendingVersion ? `, pending v${targetListing.pendingVersion}` : ""}).`
      : "First list my published Cloud AI App Store listings so I can pick which one to update.";
    const localLine = botSummaryEn
      ? `Linked local Bot(s): ${botSummaryEn}.`
      : "Auto-match the linked local Bot(s) (or list exportable local Bots if not linked yet).";
    return [
      "Please automate a version update and submission to the Botvis AI App Store.",
      targetLine,
      localLine,
      `Target publishing languages: ${localeScope.label}.`,
      "",
      "Use the built-in store tools (start with `botvis_store_publish_guide` and `botvis_store_status`) and walk me through:",
      "1. Call `botvis_store_inspect_bot` to diff my local Bot(s) against the live store version (instructions, skills, schedules, quick commands, capabilities), recommend the next SemVer version, and draft the release changelog.",
      `2. ${localeScope.instruction} Demo video is optional: keep/refresh a clean 1600×640 low-density HD local close-up banner via R2 or ImgTo.link, or use pure text walkthrough if no media is needed.`,
      "3. Present the diff, next version, target languages, and changelog in a single confirmation card.",
      "4. Once I confirm, run sanitization and security preflight (`botvis_store_prepare_pack`), submit the update (`botvis_store_submit`), and report review status and store links.",
      ...standardLines,
    ].join("\n");
  }

  // First-time publish mode
  if (locale === "zh") {
    const targetLine = botSummary
      ? `我想把本地自建的${isCluster ? "多 Bot 集群" : " AI 应用"}上架到 Botvis AI 应用商店：${botSummary}。`
      : "我想把本地自建的 AI 应用（或一组协同多 Bot 集群）上架到 Botvis AI 应用商店，请先列出我本地可上架的自建应用让我选择。";
    return [
      targetLine,
      `目标发布语言：${localeScope.label}。`,
      "",
      "请不要让我手工填表单，直接调用内置商城工具（先读 `botvis_store_publish_guide` 和 `botvis_store_status`）自动帮我准备好全部上架内容并提交审核：",
      "1. 检查当前账号发布身份（管理员免审官发 / 认证开发者提审 / 未认证提醒）并深度读取目标应用配置（`botvis_store_inspect_bot`）。",
      `2. 自动起草唯一标识 Slug、版本号、分类、品牌名称与图标，并${localeScope.instruction}`,
      "3. 演示素材按需准备：演示视频不是必须的；优先帮我制作/上传一张符合规范的 1600×640 低密度局部高清头图（通过内置 R2 或 ImgTo.link 托管），如果都不需要则保留纯文本步骤说明（显示暂无视频）。",
      "4. 用交互式确认卡把拟上架信息、目标语言范围和素材方案发我一键确认；确认后自动完成脱敏与安全预检（`botvis_store_prepare_pack`）并提交上架（`botvis_store_submit`），返回审核进度与一键安装链接。",
      ...standardLines,
    ].join("\n");
  }

  const targetLine = botSummaryEn
    ? `I want to publish my local ${isCluster ? "multi-Bot cluster" : "AI App"} to the Botvis AI App Store: ${botSummaryEn}.`
    : "I want to publish a local AI App (or multi-Bot cluster) to the Botvis AI App Store. Please list my exportable local Bots first so I can pick.";
  return [
    targetLine,
    `Target publishing languages: ${localeScope.label}.`,
    "",
    "Please handle everything conversationally using the built-in store tools (start with `botvis_store_publish_guide` and `botvis_store_status`):",
    "1. Verify my account publish role and inspect the target Bot(s) (`botvis_store_inspect_bot`).",
    `2. Auto-draft slug, version, category, concise App Store brand name & icon, and ${localeScope.instruction}`,
    "3. Prepare optional demo visuals: demo video is NOT required. By default prepare a clean 1600×640 low-density HD local close-up banner hosted via R2 or ImgTo.link (or render a demo video only if I ask; otherwise fall back cleanly to pure text walkthrough).",
    "4. Confirm the draft and target languages with me in one compact card, then run privacy sanitization & security preflight (`botvis_store_prepare_pack`), submit (`botvis_store_submit`), and share the review status and install link.",
    ...standardLines,
  ].join("\n");
}
