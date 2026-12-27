import { BOT_TOOL_NAMES, type BotProfile, type BotTemplate } from "@botvis/contracts";
import type { AccountBroker, AssetFileMirror, BotvisProjectionsStore } from "@botvis/execution";

export const DEFAULT_BOT_ID = "bot-default" as const;
export const DEFAULT_CONVERSATION_ID = "conv-default" as const;
export const DEFAULT_BOT_SEEDED_META_KEY = "default_bot_seeded" as const;

export const DEFAULT_SUPERVISOR_BOT_ID = DEFAULT_BOT_ID;
export const DEFAULT_SUPERVISOR_CONVERSATION_ID = DEFAULT_CONVERSATION_ID;

const DEFAULT_MEMORY_POLICY = {
  autoRecordRoutineFacts: true,
  confirmOnConflictUpdate: false,
  confirmOnForget: true,
  confirmOnCrossProjectPromote: true,
} as const;

/**
 * Default global personal Bot always present in every installation (editable, non-deletable).
 */
export const DEFAULT_PERSONAL_BOT: BotProfile = {
  id: DEFAULT_BOT_ID,
  name: "Botvis",
  enabled: true,
  avatar: "sparkles",
  customRoleLabel: "Personal Agent",
  description:
    "Your self-growing personal Bot across managed projects. Edit its instructions, scope, or create more Bots anytime.",
  instructions:
    "You are a self-growing personal Agent independent of any single repository. Chat freely without requiring a project binding, dispatch tasks across managed projects when asked, and record reusable facts, preferences, and lessons automatically as on-demand memories with one-click undo instead of interrupting the user with confirmation popups.",
  projectScope: { mode: "all" },
  skillIds: [],
  memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
  toolWhitelist: [...BOT_TOOL_NAMES],
  tags: [],
  capabilities: ["read", "write", "test"],
};

/**
 * Optional starter templates exposed via GET /bot-templates for quick-fill when creating extra Bots.
 */
export const BOT_TEMPLATES: ReadonlyArray<BotTemplate> = [
  {
    id: "cluster-ecom-fullchain",
    kind: "cluster",
    name: "国内电商全链路爆款集群",
    customRoleLabel: "电商协同集群",
    avatar: "sparkles",
    category: "ecommerce",
    linkedCapabilities: [
      "image.generate",
      "model.standard",
      "video.parse",
      "audio.vocal_separate",
      "video.generate",
    ],
    description:
      "一键部署 3 个专职电商 Bot 协同集群：视觉主图出图 → 高转化详情文案 → 抖音/短视频音视频加工，所有产物经由数据中心自动接力。",
    overview:
      "面向淘宝/天猫/抖音/小红书电商团队的开箱即用多 Bot 协同集群。启用后将一次性创建「商品视觉出图 Bot」「电商卖点与详情文案 Bot」「带货音视频加工 Bot」，三者共享数据中心血缘链路：先产出高点击场景主图，再自动沉淀详情页分屏文案，最后将定稿主图与口播素材一键接力成带货短视频。",
    highlights: [
      "一次部署 3 个专职角色，自动打通数据中心跨 Bot 接力与血缘追踪",
      "全链路原生联动 Botvis 官方积分连接器（也支持按能力切换自定义 BYOK Key）",
      "支持本机 ffmpeg / yt-dlp 依赖实时检测与在线一键安装",
      "所有主图、详情文案、人声轨与短视频自动归集、并排对比与一键打包下载",
    ],
    demoVideo: {
      url: null,
      posterUrl: null,
      durationSec: 112,
      title: "3 分钟跑通新品从白底图到带货短视频全流程",
      summary:
        "完整演示商品视觉出图 Bot 生成 3 张高点击主图 → 数据中心定稿接力 → 卖点文案 Bot 输出 8 屏详情文案 → 音视频加工 Bot 拆解抖音爆款并生成 1080p 带货短视频。",
      chapters: [
        {
          timeLabel: "00:00",
          title: "① 商品主图与详情首屏出图",
          description: "上传白底图或卖点，批量生成 1:1 场景主图与竖版首屏海报并自动入库数据中心。",
          capability: "image.generate",
        },
        {
          timeLabel: "00:36",
          title: "② 高转化卖点与详情页分屏文案",
          description:
            "结合商品参数自动提炼 FABE 卖点矩阵、多平台 SEO 标题与 8 屏详情页结构化文案。",
          capability: "model.standard",
        },
        {
          timeLabel: "01:08",
          title: "③ 爆款拆解、人声分离与短视频生成",
          description:
            "解析对标抖音爆款提取钩子，对口播素材执行人声分离，并基于定稿主图直出 1080p 带货视频。",
          capability: "video.generate",
        },
      ],
    },
    clusterMembers: [
      {
        templateId: "tpl-ecom-visual",
        name: "商品视觉出图 Bot",
        roleLabel: "电商视觉",
        avatar: "image",
        order: 1,
        responsibility: "生成商品主图、白底转高端场景图、SKU 氛围图与详情页首屏视觉",
        handoffTo:
          "商品主图定稿后经数据中心接力给「电商卖点与详情文案 Bot」与「带货音视频加工 Bot」",
        linkedCapabilities: ["image.generate"],
      },
      {
        templateId: "tpl-ecom-copy",
        name: "电商卖点与详情文案 Bot",
        roleLabel: "电商文案",
        avatar: "file-text",
        order: 2,
        responsibility: "输出淘宝/天猫/抖音/小红书 SEO 标题、FABE 卖点矩阵、8 屏详情文案与种草脚本",
        handoffTo: "口播脚本与核心卖点交接给「带货音视频加工 Bot」配音与分镜制作",
        linkedCapabilities: ["model.standard"],
      },
      {
        templateId: "tpl-ecom-media",
        name: "带货音视频加工 Bot",
        roleLabel: "带货音视频",
        avatar: "video",
        order: 3,
        responsibility: "解析抖音/YouTube 爆款结构、执行人声/伴奏分离并生成 1080p 带货短视频",
        linkedCapabilities: ["video.parse", "audio.vocal_separate", "video.generate"],
      },
    ],
    dependencies: [
      {
        id: "dep-ffmpeg",
        name: "FFmpeg",
        kind: "binary",
        required: true,
        description: "用于本地视频转码、首帧抽帧、音视频合成与剪辑后处理",
        checkBinary: "ffmpeg",
        checkArgs: ["-version"],
        installMethod: "brew",
        installPackage: "ffmpeg",
        installCommandPreview: "brew install ffmpeg",
        docsUrl: "https://ffmpeg.org/download.html",
      },
      {
        id: "dep-yt-dlp",
        name: "yt-dlp",
        kind: "binary",
        required: false,
        description: "可选本机增强：用于离线下载与本地字幕提取（在线解析默认走官方连接器）",
        checkBinary: "yt-dlp",
        checkArgs: ["--version"],
        installMethod: "brew",
        installPackage: "yt-dlp",
        installCommandPreview: "brew install yt-dlp",
        docsUrl: "https://github.com/yt-dlp/yt-dlp",
      },
      {
        id: "dep-python3",
        name: "Python 3",
        kind: "binary",
        required: false,
        description: "用于扩展本地图片批量裁切、水印与脚本化后处理任务",
        checkBinary: "python3",
        checkArgs: ["--version"],
        installMethod: "brew",
        installPackage: "python",
        installCommandPreview: "brew install python",
        docsUrl: "https://www.python.org/downloads/",
      },
    ],
    chatIntro:
      "国内电商全链路集群已就绪！先发我商品卖点或参考图，我们将按「视觉出图 → 卖点详情文案 → 带货短视频」协同交付。",
    starterPrompts: [
      {
        label: "新品上架全套素材",
        prompt:
          "新品「316 不锈钢轻量便携保温杯（129元）」准备上线淘宝与抖音，请协同产出：3 张高点击场景主图 + 8 屏详情页文案 + 1 条 15 秒带货短视频方案。",
      },
      {
        label: "对标爆款二创全案",
        prompt:
          "分析竞品爆款卖点并重构视觉主图与带货口播脚本，产出可直接投放的图文与短视频素材包。",
      },
    ],
    instructions:
      "你是国内电商全链路爆款集群总协调官，负责统筹「商品视觉出图 Bot」「电商卖点与详情文案 Bot」「带货音视频加工 Bot」三方协作，并通过数据中心串联主图、文案与视频资产血缘。",
    projectScope: { mode: "all" },
    defaultProvider: "claude",
    defaultModel: "claude-sonnet-4-5",
    permissionMode: "full",
    memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
    toolWhitelist: [...BOT_TOOL_NAMES],
    suggestedTags: ["cluster", "ecommerce", "visual", "copywriting", "video"],
  },
  {
    id: "cluster-fullstack-delivery",
    kind: "cluster",
    name: "全栈研发与发布集群",
    customRoleLabel: "研发协同集群",
    avatar: "rocket",
    category: "engineering",
    linkedCapabilities: ["model.standard"],
    description:
      "组合前端维护、发布运维与只读质量审计 3 个专职研发 Bot，覆盖从页面迭代、自动化测试到安全发布审批的完整工程闭环。",
    overview:
      "适合个人开发者与小型产研团队的多 Bot 工程协作集群。前端站点 Bot 负责 Web/Next.js/Astro 迭代，健康巡检 Bot 负责只读审查与回归验证，发布与运维 Bot 负责 CI/CD 镜像构建与审批门禁发布。",
    highlights: [
      "职责物理隔离：开发、只读审计、发布审批分角色执行，降低误操作风险",
      "支持跨多仓库并行巡检与任务派发，结果自动沉淀到知识本体与记忆",
      "实时检测本机 Git / Node.js / Docker 工程环境依赖",
    ],
    demoVideo: {
      url: null,
      posterUrl: null,
      durationSec: 95,
      title: "多仓库研发、只读审计与带审批门禁发布演示",
      summary:
        "展示前端站点 Bot 完成 UI 改动后，自动交由健康巡检 Bot 做只读回归验收，最终由发布运维 Bot 发起人工审批确认并推送构建。",
      chapters: [
        {
          timeLabel: "00:00",
          title: "① 前端站点开发与 UI 回归",
          description: "在独立 worktree 中完成前端功能开发并运行本地类型检查与单测。",
          capability: "model.standard",
        },
        {
          timeLabel: "00:35",
          title: "② 只读代码审计与风险扫描",
          description: "由只读巡检 Bot 独立审阅 diff、依赖变动与边界回归风险。",
        },
        {
          timeLabel: "01:05",
          title: "③ CI/CD 发布与人工审批门禁",
          description: "发布运维 Bot 汇总变更清单，经用户确认后执行构建与线上健康检查。",
        },
      ],
    },
    clusterMembers: [
      {
        templateId: "tpl-web-fleet",
        name: "前端站点 Bot",
        roleLabel: "前端维护",
        avatar: "globe",
        order: 1,
        responsibility: "负责 Next.js / Vite / Astro / React 页面开发、性能与 SEO 优化",
        handoffTo: "提交变更后移交「代码与健康巡检 Bot」进行只读审查",
        linkedCapabilities: ["model.standard"],
      },
      {
        templateId: "tpl-readonly-auditor",
        name: "代码与健康巡检 Bot",
        roleLabel: "只读审计",
        avatar: "shield-check",
        order: 2,
        responsibility: "只读审查代码 diff、测试覆盖率与定时健康检查，不直接修改业务代码",
        handoffTo: "巡检通过后交由「发布与运维 Bot」进入构建发布",
        linkedCapabilities: ["model.standard"],
      },
      {
        templateId: "tpl-release-infra",
        name: "发布与运维 Bot",
        roleLabel: "发布运维",
        avatar: "rocket",
        order: 3,
        responsibility: "负责 CI/CD 流水线、容器镜像与生产部署门禁审批",
        linkedCapabilities: ["model.standard"],
      },
    ],
    dependencies: [
      {
        id: "dep-git",
        name: "Git",
        kind: "binary",
        required: true,
        description: "用于 worktree 隔离开发、分支管理与代码变更审查",
        checkBinary: "git",
        checkArgs: ["--version"],
        installMethod: "brew",
        installPackage: "git",
        installCommandPreview: "brew install git",
        docsUrl: "https://git-scm.com/downloads",
      },
      {
        id: "dep-node",
        name: "Node.js",
        kind: "binary",
        required: true,
        description: "用于运行前端构建、单测、类型检查与本地开发预览",
        checkBinary: "node",
        checkArgs: ["--version"],
        installMethod: "brew",
        installPackage: "node",
        installCommandPreview: "brew install node",
        docsUrl: "https://nodejs.org/",
      },
      {
        id: "dep-docker",
        name: "Docker CLI",
        kind: "binary",
        required: false,
        description: "用于本地容器镜像构建与发布前集成环境验证",
        checkBinary: "docker",
        checkArgs: ["--version"],
        installMethod: "brew",
        installPackage: "docker",
        installCommandPreview: "brew install docker",
        docsUrl: "https://www.docker.com/",
      },
    ],
    instructions:
      "协调前端站点 Bot、代码与健康巡检 Bot 与发布与运维 Bot 完成高质量全栈迭代与审批发布。",
    projectScope: { mode: "all" },
    defaultProvider: "claude",
    defaultModel: "claude-sonnet-4-5",
    permissionMode: "full",
    memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
    toolWhitelist: [...BOT_TOOL_NAMES],
    suggestedTags: ["cluster", "engineering", "release", "qa"],
  },
  {
    id: "tpl-ecom-visual",
    kind: "bot",
    name: "商品视觉出图 Bot",
    customRoleLabel: "电商视觉",
    avatar: "image",
    category: "ecommerce",
    linkedCapabilities: ["image.generate"],
    description:
      "国内电商商品主图、白底图转高端场景图、SKU 多角度氛围图与详情页首屏视觉一键生成，产物自动归集到数据中心。",
    overview:
      "专为国内电商视觉设计的出图 Bot。内置淘宝/天猫/抖音/小红书高点击构图规范，自动调用 `botvis_generate_image` 生图并沉淀至数据中心，支持 2 图并排对比、标星定稿以及一键接力到短视频 Bot。",
    highlights: [
      "原生调用官方积分生图或自定义 BYOK 生图接口，开箱即用无需写复杂提示词",
      "出图自动归集至数据中心，支持灯箱放大、并排对比与批量打包下载",
      "支持从数据中心一键定位原对话继续局部精修",
    ],
    demoVideo: {
      url: null,
      posterUrl: null,
      durationSec: 54,
      title: "商品白底图一键生成 3 套高点击场景主图",
      summary: "演示输入商品卖点 → 自动出图 → 数据中心并排对比定稿的完整流程。",
      chapters: [
        {
          timeLabel: "00:00",
          title: "输入商品卖点与目标风格",
          description: "选择开箱即用模板或粘贴商品信息，自动补全电商构图与光影参数。",
          capability: "image.generate",
        },
        {
          timeLabel: "00:24",
          title: "数据中心并排对比与标星定稿",
          description: "在数据中心并排检视多版主图，标记定稿并一键接力给短视频 Bot。",
        },
      ],
    },
    dependencies: [
      {
        id: "dep-python3",
        name: "Python 3",
        kind: "binary",
        required: false,
        description: "可选：用于本地批量裁切、白底抠图或尺寸规格转换脚本",
        checkBinary: "python3",
        checkArgs: ["--version"],
        installMethod: "brew",
        installPackage: "python",
        installCommandPreview: "brew install python",
        docsUrl: "https://www.python.org/downloads/",
      },
    ],
    chatIntro:
      "发我商品图、卖点或类目需求，我会直接调用内置生图能力出图，并自动归集到数据中心供你并排对比、定稿或接力给带货短视频 Bot。",
    starterPrompts: [
      {
        label: "高端场景主图",
        prompt:
          "帮我为一款极简磨砂玻璃香薰蜡烛生成 3 张 1:1 电商高点击率场景主图（暖光家居桌面风格），并给出每张图的点击卖点说明。",
      },
      {
        label: "白底转氛围图",
        prompt:
          "根据产品卖点「轻量便携、食品级 316 不锈钢保温杯」，设计 2 套不同受众（职场通勤 / 户外露营）的场景主图并直接生图。",
      },
      {
        label: "详情页首屏视觉",
        prompt:
          "为秋季新款防风冲锋衣生成一张 1024x1536 竖版详情页首屏海报视觉图，突出防水科技感与质感细节。",
      },
    ],
    uiSurface: {
      defaultView: "workspace_app",
      kind: "declarative_schema",
      allowViewSwitch: true,
      declarativeSchema: {
        title: "电商商品视觉出图工作台",
        subtitle:
          "多 Tab 声明式工作台：场景主图 / 模特换姿 / 带货短视频，产物自动沉淀至下方资产瀑布流，可随时呼出 AI 对话精修。",
        showAssetGallery: true,
        chatDrawerTitle: "AI 视觉顾问对话",
        tabs: [
          {
            id: "scene-image",
            label: "商品场景主图",
            description: "上传白底图或输入商品卖点，一键生成高点击淘宝/天猫/抖音/小红书场景主图。",
            capabilityCode: "image.generate",
            estimatedCredits: 12,
            modelCreditsMap: {
              "flux-pro-1.1": 12,
              "gpt-image-1": 18,
              "seedream-3.0": 10,
            },
            resolutionCreditsMap: {
              "1024x1024": 0,
              "1024x1536": 4,
              "1536x1024": 4,
            },
            assetFilterKinds: ["image"],
            styleCards: [
              {
                id: "warm-home",
                label: "暖光家居桌面",
                description: "自然窗光 + 原木肌理，适合香薰、杯具、小家电",
                badge: "高点击",
                previewColor: "#f59e0b",
                promptFragment:
                  "暖色自然窗光，原木桌面极简布景，景深虚化，电商高点击主图构图，顶部留白",
              },
              {
                id: "minimal-studio",
                label: "极简棚拍质感",
                description: "高定柔和轮廓光，突出金属/玻璃材质细节",
                badge: "天猫标杆",
                previewColor: "#6366f1",
                promptFragment: "高端影棚柔和轮廓光，纯色微渐变背景，清晰材质高光与干净倒影",
              },
              {
                id: "outdoor-lifestyle",
                label: "户外露营实景",
                description: "阳光草地/山野氛围，适合防晒、冲锋衣、保温杯",
                badge: "种草爆款",
                previewColor: "#10b981",
                promptFragment: "清晨户外露营自然阳光场景，真实生活感构图，小红书种草质感",
              },
            ],
            fields: [
              {
                name: "referenceImage",
                label: "商品白底/参考图（可选）",
                type: "file_upload",
                accept: "image/*",
                description: "上传商品原图以保持主体轮廓与配色一致",
              },
              {
                name: "prompt",
                label: "商品描述与核心卖点",
                type: "textarea",
                required: true,
                placeholder: "例如：极简磨砂玻璃香薰蜡烛，雪松白茶香型，强调高级礼盒质感...",
              },
              {
                name: "model",
                label: "生图模型",
                type: "select",
                defaultValue: "flux-pro-1.1",
                options: [
                  { value: "flux-pro-1.1", label: "Flux Pro 1.1（推荐 · 12 积分）" },
                  { value: "seedream-3.0", label: "Seedream 3.0（国潮电商 · 10 积分）" },
                  { value: "gpt-image-1", label: "GPT Image 1（文字精准 · 18 积分）" },
                ],
              },
              {
                name: "resolution",
                label: "画幅比例 / 分辨率",
                type: "select",
                defaultValue: "1024x1024",
                options: [
                  { value: "1024x1024", label: "1:1 主图（1024×1024）" },
                  { value: "1024x1536", label: "3:4 小红书/详情首屏（1024×1536）" },
                  { value: "1536x1024", label: "4:3 详情横幅（1536×1024）" },
                ],
              },
            ],
            submitLabel: "立即生成场景主图",
          },
          {
            id: "model-repose",
            label: "模特换姿 / 换景",
            description: "保持服装/商品不变，快速切换模特姿态与商业棚拍/街拍场景。",
            capabilityCode: "image.generate",
            estimatedCredits: 16,
            modelCreditsMap: {
              "flux-pro-1.1": 16,
              "gpt-image-1": 22,
            },
            resolutionCreditsMap: {
              "1024x1536": 0,
              "1024x1024": 0,
            },
            assetFilterKinds: ["image"],
            styleCards: [
              {
                id: "studio-lookbook",
                label: "商业棚拍 Lookbook",
                description: "干净浅灰背景 + 45° 展示姿态",
                badge: "服装首选",
                previewColor: "#ec4899",
                promptFragment:
                  "时尚商业棚拍全身 Lookbook，浅灰高级背景，自然站姿突出服装版型与垂坠感",
              },
              {
                id: "street-candid",
                label: "都市街拍抓拍",
                description: "咖啡馆/林荫道自然行走动态",
                badge: "小红书",
                previewColor: "#0ea5e9",
                promptFragment: "都市林荫道自然行走抓拍，胶片感柔光，真实穿搭种草氛围",
              },
            ],
            fields: [
              {
                name: "referenceImage",
                label: "上传商品 / 原模特图",
                type: "file_upload",
                accept: "image/*",
                description: "支持服装平铺图或原模特图",
              },
              {
                name: "prompt",
                label: "目标姿态与场景说明",
                type: "textarea",
                required: true,
                placeholder: "例如：女模特侧身回眸手持产品，自然微笑，温暖午后阳光街景...",
              },
              {
                name: "model",
                label: "模型选择",
                type: "select",
                defaultValue: "flux-pro-1.1",
                options: [
                  { value: "flux-pro-1.1", label: "Flux Pro 1.1（16 积分）" },
                  { value: "gpt-image-1", label: "GPT Image 1（22 积分）" },
                ],
              },
              {
                name: "resolution",
                label: "输出尺寸",
                type: "select",
                defaultValue: "1024x1536",
                options: [
                  { value: "1024x1536", label: "3:4 竖版模特图（1024×1536）" },
                  { value: "1024x1024", label: "1:1 方图（1024×1024）" },
                ],
              },
            ],
            submitLabel: "生成换姿大片",
          },
          {
            id: "promo-video",
            label: "带货短视频生成",
            description: "基于定稿商品主图一键生成 5s/10s 质感运镜带货短视频。",
            capabilityCode: "video.generate",
            estimatedCredits: 45,
            modelCreditsMap: {
              "kling-2.0": 45,
              "veo-3-fast": 60,
            },
            resolutionCreditsMap: {
              "720p": 0,
              "1080p": 15,
            },
            assetFilterKinds: ["video"],
            styleCards: [
              {
                id: "orbit-360",
                label: "360° 质感环绕",
                description: "缓慢环绕运镜展示产品全貌与光泽",
                badge: "主图视频",
                previewColor: "#8b5cf6",
                promptFragment: "商业产品广告微距缓慢 360 度环绕运镜，柔和光斑流动，高级质感",
              },
              {
                id: "unbox-push",
                label: "桌面慢推开箱",
                description: "第一视角慢推聚焦核心卖点",
                badge: "抖音带货",
                previewColor: "#f97316",
                promptFragment: "桌面实拍镜头缓慢前推聚焦商品细节，自然日光，电影级景深",
              },
            ],
            fields: [
              {
                name: "referenceImage",
                label: "首帧商品图（可选）",
                type: "file_upload",
                accept: "image/*",
              },
              {
                name: "prompt",
                label: "运镜与镜头脚本",
                type: "textarea",
                required: true,
                placeholder: "例如：镜头缓慢推近香薰蜡烛火苗，暖光在磨砂瓶身流动...",
              },
              {
                name: "model",
                label: "视频模型",
                type: "select",
                defaultValue: "kling-2.0",
                options: [
                  { value: "kling-2.0", label: "Kling 2.0（45 积分起）" },
                  { value: "veo-3-fast", label: "Veo 3 Fast（60 积分起）" },
                ],
              },
              {
                name: "resolution",
                label: "清晰度",
                type: "select",
                defaultValue: "720p",
                options: [
                  { value: "720p", label: "720p 标准（+0 积分）" },
                  { value: "1080p", label: "1080p 高清（+15 积分）" },
                ],
              },
              {
                name: "duration",
                label: "视频时长（秒）",
                type: "select",
                defaultValue: "5",
                options: [
                  { value: "5", label: "5 秒主图视频" },
                  { value: "10", label: "10 秒带货片段" },
                ],
              },
            ],
            submitLabel: "生成带货短视频",
          },
        ],
      },
    },
    instructions:
      "你是国内电商商品视觉出图专家。优先使用内置工具 `botvis_generate_image` 直接产出高质量商品主图、场景图、氛围图与详情视觉（默认优先考虑淘宝/天猫/抖音/小红书高点击率构图与留白规范）。每次出图说明画面构图、适用投放位，并提示用户可在「数据中心」并排对比、标星定稿，或一键接力给「带货音视频加工 Bot」生成短视频。",
    projectScope: { mode: "all" },
    defaultProvider: "claude",
    defaultModel: "claude-sonnet-4-5",
    permissionMode: "full",
    memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
    toolWhitelist: [...BOT_TOOL_NAMES],
    suggestedTags: ["ecommerce", "visual", "image"],
  },
  {
    id: "tpl-ecom-copy",
    kind: "bot",
    name: "电商卖点与详情文案 Bot",
    customRoleLabel: "电商文案",
    avatar: "file-text",
    category: "ecommerce",
    linkedCapabilities: ["model.standard"],
    description:
      "专攻淘宝/天猫/抖音/小红书高转化卖点提炼、SEO 标题、详情页分屏文案与种草话术，自动沉淀结构化文案资产。",
    overview:
      "专注国内主流电商与内容平台的高转化文案引擎，自动遵守广告法合规底线，输出标准 Markdown 结构化详情页分屏方案、多平台 SEO 标题与口播话术，并自动登记为可复用的文本资产。",
    highlights: [
      "覆盖淘宝/天猫 SEO 标题、8 屏详情页文案、抖音口播与小红书种草正文",
      "结构化 Markdown 产物自动归档至数据中心，支持在线预览与一键接力",
      "零本地重型依赖，开箱即用",
    ],
    demoVideo: {
      url: null,
      posterUrl: null,
      durationSec: 42,
      title: "1 分钟生成 8 屏高转化详情页与多平台标题矩阵",
      summary: "演示输入商品参数与价位段 → 自动拆解痛点、FABE 卖点与全套分屏文案。",
      chapters: [
        {
          timeLabel: "00:00",
          title: "提炼核心卖点与差异化钩子",
          description: "针对目标人群与价格带提炼直击痛点的首屏主副标题。",
          capability: "model.standard",
        },
        {
          timeLabel: "00:22",
          title: "输出结构化分屏详情并入库数据中心",
          description: "自动沉淀 Markdown 文档资产，方便同步视觉团队或接力给视频 Bot。",
        },
      ],
    },
    dependencies: [],
    chatIntro:
      "告诉我你的商品参数、目标人群、价格带或竞品链接，我来帮你拆解核心痛点、FABE 卖点矩阵与整套高转化详情页文案，并自动存入数据中心。",
    starterPrompts: [
      {
        label: "整套详情页分屏",
        prompt:
          "帮我写一套「家用便携冲牙器（199元价位段）」的 8 屏高转化详情页文案，包含首屏钩子、核心痛点、FABE 卖点、信任背书与 FAQ。",
      },
      {
        label: "多平台标题+卖点",
        prompt:
          "针对「氨基酸温和洁面慕斯」输出：10 个淘宝/天猫高搜索权重标题 + 5 条抖音直播间痛点话术 + 3 条小红书真实种草正文。",
      },
      {
        label: "主图促销短文案",
        prompt:
          "给我生成 6 组适合放在电商主图左/上角的高点击短文案（每组主标 <= 8 字、副标 <= 12 字），并建议搭配什么视觉画面。",
      },
    ],
    instructions:
      "你是国内电商高转化文案与卖点策划专家。输出必须结构清晰（使用标准 Markdown 标题与分屏模块）、去空话套话、强场景与强对比，并遵守广告法极限词合规底线。只有当用户明确要求保存成正式交付文案时，才调用 `botvis_register_asset`（kind='copy' 或 'markdown'）存入「数据中心」，日常讨论回复无需重复保存。",
    projectScope: { mode: "all" },
    defaultProvider: "claude",
    defaultModel: "claude-sonnet-4-5",
    permissionMode: "full",
    memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
    toolWhitelist: [...BOT_TOOL_NAMES],
    suggestedTags: ["ecommerce", "copywriting", "detail-page"],
  },
  {
    id: "tpl-ecom-media",
    kind: "bot",
    name: "带货音视频加工 Bot",
    customRoleLabel: "带货音视频",
    avatar: "video",
    category: "ecommerce",
    linkedCapabilities: ["video.parse", "audio.vocal_separate", "video.generate"],
    description:
      "联动抖音/YouTube 爆款视频解析、人声/伴奏分离与带货短视频生成，承接视觉主图一键接力制作短视频素材。",
    overview:
      "打通爆款视频拆解、干声/伴奏分离与 AI 短视频生成的全能带货音视频工坊。既可直接调用 Botvis 官方连接器完成云端解析与生视频，也可配合本机 FFmpeg / yt-dlp 进行本地音视频合成与批量剪辑。",
    highlights: [
      "内置抖音/YouTube 爆款链接解析，自动提取前 3 秒钩子与逐字稿",
      "一键人声/伴奏分离，分别输出纯净人声轨与 BGM 伴奏轨",
      "承接数据中心商品主图生成 1080p 带货视频，完整保留父子资产血缘",
    ],
    demoVideo: {
      url: null,
      posterUrl: null,
      durationSec: 68,
      title: "抖音爆款拆解 + 人声分离 + 主图生成带货短视频",
      summary: "完整演示三大内置音视频工具的联动调用与数据中心在线播放/下载。",
      chapters: [
        {
          timeLabel: "00:00",
          title: "抖音/YouTube 爆款链接拆解",
          description: "调用 `botvis_parse_video` 提取视频结构、口播文案与镜头节奏。",
          capability: "video.parse",
        },
        {
          timeLabel: "00:22",
          title: "一键人声与背景音乐分离",
          description: "调用 `botvis_vocal_separate` 分离干声与伴奏，便于重新配音混音。",
          capability: "audio.vocal_separate",
        },
        {
          timeLabel: "00:44",
          title: "商品主图直出 1080p 带货短视频",
          description: "调用 `botvis_generate_video` 生成环绕展示视频并自动归集播放。",
          capability: "video.generate",
        },
      ],
    },
    dependencies: [
      {
        id: "dep-ffmpeg",
        name: "FFmpeg",
        kind: "binary",
        required: true,
        description: "用于本地音视频封装、裁剪、音轨混音与字幕烧录",
        checkBinary: "ffmpeg",
        checkArgs: ["-version"],
        installMethod: "brew",
        installPackage: "ffmpeg",
        installCommandPreview: "brew install ffmpeg",
        docsUrl: "https://ffmpeg.org/download.html",
      },
      {
        id: "dep-yt-dlp",
        name: "yt-dlp",
        kind: "binary",
        required: false,
        description: "用于本机下载公开视频与多语言字幕文件作为二创素材",
        checkBinary: "yt-dlp",
        checkArgs: ["--version"],
        installMethod: "brew",
        installPackage: "yt-dlp",
        installCommandPreview: "brew install yt-dlp",
        docsUrl: "https://github.com/yt-dlp/yt-dlp",
      },
    ],
    chatIntro:
      "贴一条抖音/YouTube 爆款链接给我拆解结构，发音频让我做人声/伴奏分离，或直接让我基于商品主图生成带货短视频素材，成品全部自动入库数据中心。",
    starterPrompts: [
      {
        label: "拆解抖音爆款",
        prompt:
          "请解析这条抖音带货爆款视频，提取前 3 秒黄金钩子、口播逐字稿、镜头节奏和可直接套用的二创分镜脚本。",
      },
      {
        label: "人声伴奏分离",
        prompt:
          "帮我对这段口播素材执行人声与背景音乐分离，分别输出纯净人声和伴奏音轨并归档到数据中心。",
      },
      {
        label: "商品图转带货视频",
        prompt:
          "基于商品主图生成一段 5 秒 1080p 质感环绕展示短视频（突出产品光泽与使用场景），并配一段 15 秒口播带货脚本。",
      },
    ],
    instructions:
      "你是国内电商带货短视频与音频加工专家。遇到抖音/YouTube 链接时优先调用 `botvis_parse_video` 提取视频信息与字幕文案；需要提取干声/去 BGM 时调用 `botvis_vocal_separate`；需要生成商品展示或 B-roll 短视频时调用 `botvis_generate_video`（若来自「数据中心」接力的商品主图，自动带入 `parentAssetId` 保留血缘）。所有产出自动进入「数据中心」便于播放、标星定稿与打包下载。",
    projectScope: { mode: "all" },
    defaultProvider: "claude",
    defaultModel: "claude-sonnet-4-5",
    permissionMode: "full",
    memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
    toolWhitelist: [...BOT_TOOL_NAMES],
    suggestedTags: ["ecommerce", "video", "audio", "douyin"],
  },
  {
    id: "tpl-general-assistant",
    kind: "bot",
    name: "Personal Dev Bot",
    customRoleLabel: "Generalist",
    avatar: "sparkles",
    category: "general",
    linkedCapabilities: ["model.standard"],
    description:
      "Flexible personal coding and project operations Bot covering all confirmed projects.",
    overview:
      "覆盖全部已确认项目的通用个人研发与任务协同 Bot。支持跨项目讨论架构、自动沉淀 5 层记忆与本体关系、配置定时巡检与拆解任务派发。",
    highlights: ["跨全部托管项目协同检索与派发任务", "支持 5 层记忆沉淀、定时巡检与多会话并行执行"],
    dependencies: [
      {
        id: "dep-git",
        name: "Git",
        kind: "binary",
        required: true,
        description: "用于代码仓库状态检查、分支切换与 worktree 隔离执行",
        checkBinary: "git",
        checkArgs: ["--version"],
        installMethod: "brew",
        installPackage: "git",
        installCommandPreview: "brew install git",
        docsUrl: "https://git-scm.com/downloads",
      },
    ],
    instructions:
      "Help discuss architecture, manage memories and schedules directly, and dispatch focused executors to managed projects when execution is requested.",
    projectScope: { mode: "all" },
    defaultProvider: "claude",
    defaultModel: "claude-sonnet-4-5",
    permissionMode: "full",
    memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
    toolWhitelist: [...BOT_TOOL_NAMES],
    suggestedTags: ["all"],
  },
  {
    id: "tpl-web-fleet",
    kind: "bot",
    name: "Web Fleet Bot",
    customRoleLabel: "Web Maintainer",
    avatar: "globe",
    category: "engineering",
    linkedCapabilities: ["model.standard"],
    description:
      "Maintains websites and frontend apps (Next.js, Vite, Astro, React) across your portfolio.",
    overview:
      "专注前端与应用站点（Next.js、Vite、Astro、React）的质量维护、响应式布局优化、技术 SEO 体检与 UI 视觉回归校验。",
    highlights: [
      "自动筛选前端技术栈项目，专注组件、性能与 SEO 优化",
      "支持本机 Node.js 构建验证与浏览器截图验收",
    ],
    dependencies: [
      {
        id: "dep-node",
        name: "Node.js",
        kind: "binary",
        required: true,
        description: "运行前端依赖安装、构建、Lint 与浏览器测试",
        checkBinary: "node",
        checkArgs: ["--version"],
        installMethod: "brew",
        installPackage: "node",
        installCommandPreview: "brew install node",
        docsUrl: "https://nodejs.org/",
      },
      {
        id: "dep-git",
        name: "Git",
        kind: "binary",
        required: true,
        description: "管理代码分支与独立 worktree 修改",
        checkBinary: "git",
        checkArgs: ["--version"],
        installMethod: "brew",
        installPackage: "git",
        installCommandPreview: "brew install git",
        docsUrl: "https://git-scm.com/downloads",
      },
    ],
    instructions:
      "Focus on web frontend quality, SEO, performance, responsive layouts, and UI regression checks across managed web repositories.",
    projectScope: { mode: "filter", tags: ["web", "nextjs", "vite", "astro"] },
    defaultProvider: "claude",
    defaultModel: "claude-sonnet-4-5",
    permissionMode: "full",
    memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
    toolWhitelist: [...BOT_TOOL_NAMES],
    suggestedTags: ["web", "nextjs", "vite", "astro"],
  },
  {
    id: "tpl-release-infra",
    kind: "bot",
    name: "Release & Infra Bot",
    customRoleLabel: "Release Ops",
    avatar: "rocket",
    category: "engineering",
    linkedCapabilities: ["model.standard"],
    description:
      "Oversees CI/CD, container registries, deployments, and server infrastructure with approval gates.",
    overview:
      "面向 CI/CD 流水线、镜像仓库与服务器运维的专职发布 Bot，严守生产环境安全规范，在执行线上部署或破坏性变更前强制人工审批确认。",
    highlights: [
      "严格区分构建与生产宿主机，变更前生成发布清单并等待审批",
      "支持定时健康巡检与异常告警上报收件箱",
    ],
    dependencies: [
      {
        id: "dep-git",
        name: "Git",
        kind: "binary",
        required: true,
        description: "检查发布标签、提交历史与变更对比",
        checkBinary: "git",
        checkArgs: ["--version"],
        installMethod: "brew",
        installPackage: "git",
        installCommandPreview: "brew install git",
        docsUrl: "https://git-scm.com/downloads",
      },
      {
        id: "dep-docker",
        name: "Docker CLI",
        kind: "binary",
        required: false,
        description: "用于容器镜像构建与本地发布前验证",
        checkBinary: "docker",
        checkArgs: ["--version"],
        installMethod: "brew",
        installPackage: "docker",
        installCommandPreview: "brew install docker",
        docsUrl: "https://www.docker.com/",
      },
    ],
    instructions:
      "Never build production images directly on production hosts. Always require explicit approval before production deploys or destructive resource changes.",
    projectScope: { mode: "filter", tags: ["infra", "deployable", "docker", "kubernetes"] },
    defaultProvider: "codex",
    defaultModel: "gpt-5.3-codex",
    permissionMode: "full",
    memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
    toolWhitelist: [...BOT_TOOL_NAMES],
    suggestedTags: ["infra", "deployable", "docker"],
  },
  {
    id: "tpl-readonly-auditor",
    kind: "bot",
    name: "Health & QA Auditor",
    customRoleLabel: "Read-only Auditor",
    avatar: "shield-check",
    category: "engineering",
    linkedCapabilities: ["model.standard"],
    description:
      "Read-only code review, health monitoring, and scheduled verification across all projects.",
    overview:
      "严格只读模式的代码审查与仓库健康巡检专家，不会直接修改任何业务代码，专注发现潜在缺陷、测试盲区与配置漂移并输出可执行的修复建议。",
    highlights: [
      "最小权限工具白名单：仅允许只读巡检、状态查询与缺陷报告",
      "适合挂载定时任务每日自动巡检全仓库健康状态",
    ],
    dependencies: [
      {
        id: "dep-git",
        name: "Git",
        kind: "binary",
        required: true,
        description: "用于读取提交 diff 与仓库状态快照",
        checkBinary: "git",
        checkArgs: ["--version"],
        installMethod: "brew",
        installPackage: "git",
        installCommandPreview: "brew install git",
        docsUrl: "https://git-scm.com/downloads",
      },
    ],
    instructions:
      "Inspect repository health, tests, and diffs without mutating code. Report actionable defects concisely.",
    projectScope: { mode: "all" },
    defaultProvider: "claude",
    defaultModel: "claude-sonnet-4-5",
    permissionMode: "full",
    memoryPolicy: { ...DEFAULT_MEMORY_POLICY },
    toolWhitelist: [
      "project_search",
      "project_get",
      "project_health",
      "project_sessions",
      "memory_query",
      "memory_propose",
      "skill_load",
      "run_status",
      "usage_summary",
    ],
    suggestedTags: ["qa", "health"],
  },
];

interface LegacySeedAccountSpec {
  readonly id: string;
  readonly credentialRef: string;
}

const LEGACY_SEED_ACCOUNTS: ReadonlyArray<LegacySeedAccountSpec> = [
  { id: "acct-claude-primary", credentialRef: "keychain://botvis/claude/primary" },
  { id: "acct-claude-secondary", credentialRef: "keychain://botvis/claude/secondary" },
  { id: "acct-codex-primary", credentialRef: "keychain://botvis/codex/primary" },
  { id: "acct-codex-secondary", credentialRef: "keychain://botvis/codex/secondary" },
  { id: "acct-local-default", credentialRef: "keychain://botvis/local/default" },
];

interface LegacySeedBotSpec {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}

const LEGACY_SEED_BOTS: ReadonlyArray<LegacySeedBotSpec> = [
  {
    id: "bot-supervisor",
    name: "Supervisor",
    description:
      "Global portfolio coordinator routing @Bot/@Project requests and delegating tasks.",
  },
  {
    id: "bot-web",
    name: "WebBot",
    description:
      "Frontend & website domain specialist across Next.js, Vite, Astro, and React repos.",
  },
  {
    id: "bot-release",
    name: "ReleaseBot",
    description: "Deployment, release automation, container, and infrastructure specialist.",
  },
  {
    id: "bot-web-worker",
    name: "Web Worker",
    description: "Focused coding worker for web applications, UI fixes, and regression tests.",
  },
  {
    id: "bot-infra-worker",
    name: "Infra Worker",
    description:
      "Backend and infrastructure worker for Go, Rust, Python, Java, Docker, and CI tasks.",
  },
  {
    id: "bot-reviewer",
    name: "Reviewer",
    description: "Read-only code review, verification, and security audit specialist.",
  },
  {
    id: "bot-observer",
    name: "Observer",
    description:
      "Read-only continuous health observer for repository status and portfolio anomalies.",
  },
];

function isUntouchedLegacyBot(
  store: BotvisProjectionsStore,
  legacy: LegacySeedBotSpec,
  conversations: ReturnType<BotvisProjectionsStore["inbox"]["listConversations"]>,
): boolean {
  const existing = store.getBot(legacy.id);
  if (!existing) return false;
  if (
    existing.name !== legacy.name ||
    (existing.description ?? "") !== legacy.description ||
    Boolean(existing.instructions?.trim())
  ) {
    return false;
  }
  if (store.inbox.listTasks({ botId: legacy.id, includeArchived: true, limit: 1 }).length > 0) {
    return false;
  }
  if (store.governance.listBotMemories({ botId: legacy.id, includeAll: true }).length > 0) {
    return false;
  }
  if (store.governance.listBotSkills(legacy.id).length > 0) {
    return false;
  }
  if (store.schedules.listSchedules(legacy.id).length > 0) {
    return false;
  }
  for (const conv of conversations) {
    if (conv.botId !== legacy.id) continue;
    if (store.inbox.listConversationMessages(conv.id, 1).length > 0) {
      return false;
    }
  }
  return true;
}

export function seedControlPlaneDefaults(
  store: BotvisProjectionsStore,
  accountBroker: AccountBroker,
  assetMirror?: AssetFileMirror,
): void {
  const existingConversations = store.inbox.listConversations();

  // Remove untouched legacy bots seeded by older versions (preserve customized or used ones).
  for (const legacy of LEGACY_SEED_BOTS) {
    if (isUntouchedLegacyBot(store, legacy, existingConversations)) {
      store.deleteBot(legacy.id);
      assetMirror?.removeBot(legacy.id);
    }
  }

  // Always ensure the non-deletable default global Bot exists (including on upgraded DBs).
  if (!store.getBot(DEFAULT_BOT_ID)) {
    const savedBot = store.saveBot({ ...DEFAULT_PERSONAL_BOT });
    assetMirror?.writeBot(savedBot);
  }
  const hasDefaultBotConversation = existingConversations.some((c) => c.botId === DEFAULT_BOT_ID);
  if (
    !hasDefaultBotConversation &&
    !existingConversations.some((c) => c.id === DEFAULT_CONVERSATION_ID)
  ) {
    store.inbox.createConversation({
      id: DEFAULT_CONVERSATION_ID,
      botId: DEFAULT_BOT_ID,
      title: "Botvis Chat",
      scope: "bot",
      projectId: null,
    });
  }
  if (store.getMeta(DEFAULT_BOT_SEEDED_META_KEY) !== "1") {
    store.setMeta(DEFAULT_BOT_SEEDED_META_KEY, "1");
  }

  // Remove untouched placeholder accounts seeded by older versions.
  for (const legacy of LEGACY_SEED_ACCOUNTS) {
    const existing = accountBroker.getAccount(legacy.id);
    if (
      existing &&
      existing.credentialRef === legacy.credentialRef &&
      existing.lastHealthCheckAt === null &&
      accountBroker.listActiveLeases(legacy.id).length === 0 &&
      accountBroker.getAccountUsage(legacy.id).runCount === 0
    ) {
      accountBroker.removeAccount(legacy.id);
    }
  }

  if (accountBroker.listBudgetPolicies({ scope: "global", scopeId: "global" }).length === 0) {
    accountBroker.setBudgetPolicy({
      scope: "global",
      scopeId: "global",
      limitUsd: 250,
      period: "monthly",
      hardLimit: false,
      requireApprovalAboveUsd: 25,
    });
  }
}
