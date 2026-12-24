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
  readonly mode: BotStorePromptMode;
  readonly locale: "zh" | "en";
  readonly selectedBots: ReadonlyArray<BotStorePromptBotRef>;
  readonly targetListing?: BotStorePromptListingRef | null | undefined;
  readonly publisherMode?:
    | "official_direct"
    | "review_required"
    | "developer_role_required"
    | "not_signed_in"
    | undefined;
}

export function buildBotStoreAssistantPrompt(input: BuildBotStorePromptInput): string {
  const { mode, locale, selectedBots, targetListing } = input;
  const isCluster = selectedBots.length > 1;
  const botSummary =
    selectedBots.length > 0 ? selectedBots.map((b) => `${b.name} (${b.id})`).join("、") : "";
  const botSummaryEn =
    selectedBots.length > 0 ? selectedBots.map((b) => `${b.name} (${b.id})`).join(", ") : "";

  if (mode === "update") {
    if (locale === "zh") {
      const targetLine = targetListing
        ? `目标已上架商城包：${targetListing.name}（slug: ${targetListing.slug}，当前线上版本 v${targetListing.latestVersion}${targetListing.pendingVersion ? `，待审核版本 v${targetListing.pendingVersion}` : ""}）。`
        : "请先列出我已上架的云端 Bot 商城包，让我选择要更新版本的一个。";
      const localLine = botSummary
        ? `关联的本地自建 Bot：${botSummary}。`
        : "请自动匹配关联的本地自建 Bot（如未关联请列出本地可上架 Bot 让我选择）。";
      return [
        "请帮我自动化完成 Botvis 云端商城的「版本更新与提审」。",
        targetLine,
        localLine,
        "",
        "请直接调用内置商城工具（先读 `botvis_store_publish_guide` 和 `botvis_store_status`），并按以下流程带我完成：",
        "1. 调用 `botvis_store_inspect_bot` 对比本地最新配置与线上当前版本的差异（指令、Skills、定时任务、快捷指令、能力槽位），自动给出 SemVer 版本号建议（patch/minor/major）和更新日志草稿。",
        "2. 基于实际变更自动更新中英文双语简介、亮点、开箱示例与流程步骤表；封面/截图按需刷新（演示视频非必须，没有视频时用截图封面或纯文本流程说明即可；需要云端托管素材时优先走内置 R2 或 ImgTo.link）。",
        "3. 用交互式确认卡把变更摘要、拟定版本号、更新日志发我一键确认。",
        "4. 我确认后自动执行隐私脱敏与安全预检（`botvis_store_prepare_pack`），无阻塞项后直接提交新版（`botvis_store_submit`），最后反馈审核状态和商城链接。",
      ].join("\n");
    }

    const targetLine = targetListing
      ? `Target published Bot Store listing: ${targetListing.name} (slug: ${targetListing.slug}, live v${targetListing.latestVersion}${targetListing.pendingVersion ? `, pending v${targetListing.pendingVersion}` : ""}).`
      : "First list my published Cloud Bot Store listings so I can pick which one to update.";
    const localLine = botSummaryEn
      ? `Linked local Bot(s): ${botSummaryEn}.`
      : "Auto-match the linked local Bot(s) (or list exportable local Bots if not linked yet).";
    return [
      "Please automate a version update and submission to the Botvis Cloud Bot Store.",
      targetLine,
      localLine,
      "",
      "Use the built-in store tools (start with `botvis_store_publish_guide` and `botvis_store_status`) and walk me through:",
      "1. Call `botvis_store_inspect_bot` to diff my local Bot(s) against the live store version (instructions, skills, schedules, quick commands, capabilities), recommend the next SemVer version, and draft the release changelog.",
      "2. Update bilingual EN/ZH copy, highlights, starter prompts, and walkthrough chapters as needed. Demo video is optional: keep/refresh a cover screenshot via R2 or ImgTo.link, or use pure text walkthrough if no media is needed.",
      "3. Present the diff, next version, and changelog in a single confirmation card.",
      "4. Once I confirm, run sanitization and security preflight (`botvis_store_prepare_pack`), submit the update (`botvis_store_submit`), and report review status and store links.",
    ].join("\n");
  }

  // First-time publish mode
  if (locale === "zh") {
    const targetLine = botSummary
      ? `我想把本地自建的${isCluster ? "多 Bot 集群" : " Bot"}上架到 Botvis 云端商城：${botSummary}。`
      : "我想把本地自建的 Bot（或一组协同 Bot 集群）上架到 Botvis 云端商城，请先列出我本地可上架的自建 Bot 让我选择。";
    return [
      targetLine,
      "",
      "请不要让我手工填表单，直接调用内置商城工具（先读 `botvis_store_publish_guide` 和 `botvis_store_status`）自动帮我准备好全部上架内容并提交审核：",
      "1. 检查当前账号发布身份（管理员免审官发 / 认证开发者提审 / 未认证提醒）并深度读取目标 Bot 配置（`botvis_store_inspect_bot`）。",
      "2. 自动起草唯一标识 Slug、版本号、分类、图标，以及完整的中英文双语名称、角色、简介、核心亮点、开箱对话示例和流程步骤表。",
      "3. 演示素材按需准备：演示视频不是必须的；优先帮我生成/上传一张封面图或使用我的截图（通过内置 R2 或 ImgTo.link 托管），如果都不需要则保留纯文本步骤说明（显示暂无视频）。",
      "4. 用交互式确认卡把拟上架信息和素材方案发我一键确认；确认后自动完成脱敏与安全预检（`botvis_store_prepare_pack`）并提交上架（`botvis_store_submit`），返回审核进度与一键安装链接。",
    ].join("\n");
  }

  const targetLine = botSummaryEn
    ? `I want to publish my local ${isCluster ? "multi-Bot cluster" : "Bot"} to the Botvis Cloud Bot Store: ${botSummaryEn}.`
    : "I want to publish a local Bot (or multi-Bot cluster) to the Botvis Cloud Bot Store. Please list my exportable local Bots first so I can pick.";
  return [
    targetLine,
    "",
    "Please handle everything conversationally using the built-in store tools (start with `botvis_store_publish_guide` and `botvis_store_status`):",
    "1. Verify my account publish role and inspect the target Bot(s) (`botvis_store_inspect_bot`).",
    "2. Auto-draft slug, version, category, icon, and complete bilingual EN/ZH name, role, description, overview, highlights, starter prompts, and walkthrough chapters.",
    "3. Prepare optional demo visuals: demo video is NOT required. By default prepare a cover/screenshot hosted via R2 or ImgTo.link (or render a demo video only if I ask; otherwise fall back cleanly to pure text walkthrough).",
    "4. Confirm the draft with me in one compact card, then run privacy sanitization & security preflight (`botvis_store_prepare_pack`), submit (`botvis_store_submit`), and share the review status and install link.",
  ].join("\n");
}
