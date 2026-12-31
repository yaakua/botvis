import type { Conversation, Schedule } from "@botvis/contracts";
import {
  ArrowUpCircleIcon,
  BarChart3Icon,
  BookmarkIcon,
  BrainCircuitIcon,
  CalendarClockIcon,
  CheckCheckIcon,
  CloudUploadIcon,
  CoinsIcon,
  FolderArchiveIcon,
  FolderKanbanIcon,
  GiftIcon,
  HistoryIcon,
  InboxIcon,
  KeyRoundIcon,
  MessageSquareHeartIcon,
  MessageSquareIcon,
  MessagesSquareIcon,
  PlugIcon,
  PlusIcon,
  ShieldCheckIcon,
  SparklesIcon,
  StoreIcon,
} from "lucide-react";

import { getClientSettings } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  getSidebarViewUnreadCounts,
  setSidebarViewMode,
  subscribeSidebarAssetHubEnabled,
  subscribeSidebarViewUnreadCounts,
} from "~/sidebarViewMode/sidebarViewMode";
import { environmentThreadShells } from "~/state/threads";
import { useUiStateStore } from "~/uiStateStore";
import type {
  ExperimentalWebCommandPaletteContext,
  ExperimentalWebCommandPaletteItem,
} from "../../../../apps/web/src/product/WebFeature.ts";
import { createBotvisApiClient, type BotRosterItem } from "../api.ts";
import {
  getBotvisStoreSnapshot,
  markBotvisBotReadOptimistic,
  openBotvisAllSessionsPage,
  openBotvisBotSettings,
  openBotvisCreateDialog,
  openBotvisCreditTopupModal,
  openBotvisScheduleDrawer,
  openBotvisWelcomeOnboarding,
  quoteBotvisAssetInComposer,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisDraftConversation,
  setBotvisWorkspaceMode,
  subscribeBotvisStore,
} from "../context/BotvisContext.tsx";
import {
  localizeBuiltInBotDescription,
  localizeBuiltInBotRoleLabel,
  normalizeBotvisLocale,
  type BotvisLocale,
} from "../i18n.ts";
import { BotvisBotAvatar } from "./BotvisBotAvatar.tsx";
import {
  getSilentScheduleConversationIds,
  subscribeSilentScheduleTargets,
} from "@t3tools/client-runtime/state/task-run-badges";
import { resolveActiveConversationForBot } from "./botLiveStatus.logic.ts";
import {
  isBotCompletionUnread,
  resolveBotCharacterState,
  resolveBotSidebarStatus,
  resolveMarkReadTimestamp,
  sortBotsByRecentActivity,
} from "./BotvisSidebarSection.logic.ts";
import { openSessionCenter } from "./sessionCenterStore.ts";
import { invokeClearTaskRunAlerts, subscribeTaskRunReadState } from "./taskRunReadStateStore.ts";

const ICON_CLASS = "size-4 shrink-0 text-muted-foreground";
const DEFAULT_BOT_ID = "bot-default";
const ROOT_BOT_LIMIT = 5;

interface CachedRemotePaletteData {
  baseUrl: string | null;
  conversations: ReadonlyArray<Conversation>;
  schedules: ReadonlyArray<Schedule>;
}

let remoteCache: CachedRemotePaletteData = {
  baseUrl: null,
  conversations: [],
  schedules: [],
};

const remoteDataListeners = new Set<() => void>();
let inFlightBaseUrl: string | null = null;

function notifyRemoteDataListeners(): void {
  for (const listener of remoteDataListeners) {
    listener();
  }
}

function resolveBaseUrl(context: ExperimentalWebCommandPaletteContext): string {
  return (context.environmentHttpBaseUrl ?? "").replace(/\/+$/, "");
}

function refreshRemoteData(baseUrl: string): void {
  if (inFlightBaseUrl === baseUrl) return;
  inFlightBaseUrl = baseUrl;
  const api = createBotvisApiClient({ baseUrl });
  void Promise.allSettled([api.listConversations(), api.listSchedules()])
    .then(([conversationsResult, schedulesResult]) => {
      const conversations =
        conversationsResult.status === "fulfilled"
          ? [...conversationsResult.value].toSorted(
              (left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt),
            )
          : remoteCache.baseUrl === baseUrl
            ? remoteCache.conversations
            : [];
      const schedules =
        schedulesResult.status === "fulfilled"
          ? [...schedulesResult.value].toSorted(
              (left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt),
            )
          : remoteCache.baseUrl === baseUrl
            ? remoteCache.schedules
            : [];
      remoteCache = { baseUrl, conversations, schedules };
      notifyRemoteDataListeners();
    })
    .finally(() => {
      if (inFlightBaseUrl === baseUrl) {
        inFlightBaseUrl = null;
      }
    });
}

function buildBotDescription(
  bot: BotRosterItem,
  t: (en: string, zh: string) => string,
  locale: BotvisLocale,
  isUnread: boolean,
): string | undefined {
  const parts: string[] = [];
  const roleLabel = localizeBuiltInBotRoleLabel(bot.customRoleLabel, locale);
  const description = localizeBuiltInBotDescription(bot.description, locale);
  if (roleLabel) {
    parts.push(roleLabel);
  } else if (description) {
    parts.push(description);
  }
  const status = resolveBotSidebarStatus(bot, t, { isUnread });
  if (status.compactLabel) {
    parts.push(status.compactLabel);
  } else if (parts.length === 0 && bot.lastMessagePreview?.trim()) {
    parts.push(bot.lastMessagePreview.trim());
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

export function buildBotvisCommandPaletteItems(
  context: ExperimentalWebCommandPaletteContext,
  options?: {
    readonly bots?: ReadonlyArray<BotRosterItem>;
    readonly conversations?: ReadonlyArray<Conversation>;
    readonly schedules?: ReadonlyArray<Schedule>;
  },
): ReadonlyArray<ExperimentalWebCommandPaletteItem> {
  const locale = normalizeBotvisLocale(context.locale);
  const isZh = locale === "zh";
  const t = (en: string, zh: string): string => (isZh ? zh : en);
  const baseUrl = resolveBaseUrl(context);
  const store = getBotvisStoreSnapshot();
  const bots = options?.bots ?? store.bots;
  const conversations =
    options?.conversations ?? (remoteCache.baseUrl === baseUrl ? remoteCache.conversations : []);
  const schedules =
    options?.schedules ?? (remoteCache.baseUrl === baseUrl ? remoteCache.schedules : []);

  const orderedBots = sortBotsByRecentActivity(bots, (bot) =>
    isBotCompletionUnread(bot, store.localBotReadState[bot.id]),
  );
  const botById = new Map(orderedBots.map((bot) => [bot.id, bot] as const));

  const items: ExperimentalWebCommandPaletteItem[] = [];

  for (const [index, bot] of orderedBots.entries()) {
    const isUnread = isBotCompletionUnread(bot, store.localBotReadState[bot.id]);
    const description = buildBotDescription(bot, t, locale, isUnread);
    items.push({
      id: `botvis:bot:${bot.id}`,
      groupId: "botvis:bots",
      groupLabel: t("Bots", "Bot"),
      showInRoot: index < ROOT_BOT_LIMIT,
      title: bot.name,
      ...(description ? { description } : {}),
      searchTerms: [
        bot.name,
        bot.id,
        bot.customRoleLabel ?? "",
        bot.description ?? "",
        bot.lastMessagePreview ?? "",
        "bot",
        "assistant",
        "机器人",
        "助手",
      ].filter((term) => term.length > 0),
      icon: (
        <BotvisBotAvatar
          avatar={bot.avatar}
          botId={bot.id}
          state={resolveBotCharacterState(bot)}
          size={18}
          decorative
        />
      ),
      run: async ({ navigate }) => {
        const currentStore = getBotvisStoreSnapshot();
        const allThreads = appAtomRegistry.get(environmentThreadShells.threadShellsAtom);
        const scopedThreads = currentStore.activeEnvironmentId
          ? allThreads.filter((thread) => thread.environmentId === currentStore.activeEnvironmentId)
          : allThreads;
        const effectiveConversations =
          currentStore.conversations.length > 0 ? currentStore.conversations : conversations;
        const currentConversationId = currentStore.selectedConversationByBot[bot.id] ?? null;
        const targetConversationId = resolveActiveConversationForBot({
          botId: bot.id,
          conversations: effectiveConversations,
          threads: scopedThreads,
          currentConversationId,
          threadLastVisitedAtById: useUiStateStore.getState().threadLastVisitedAtById,
          silentConversationIds: getSilentScheduleConversationIds(),
          pendingConfirmationConversationIds: bot.pendingConfirmationConversationIds?.length
            ? new Set(bot.pendingConfirmationConversationIds)
            : undefined,
        });
        const unreadNow = isBotCompletionUnread(bot, currentStore.localBotReadState[bot.id]);
        const hasUnreadOverride = currentStore.localBotReadState[bot.id]?.mode === "unread";
        if (unreadNow || hasUnreadOverride) {
          const readAt = resolveMarkReadTimestamp(bot.lastCompletedAt);
          const scopedReadConvId = targetConversationId ?? currentConversationId;
          markBotvisBotReadOptimistic(bot.id, readAt);
          void createBotvisApiClient({ baseUrl })
            .markBotRead(
              bot.id,
              scopedReadConvId
                ? { readAt, conversationId: scopedReadConvId }
                : { readAt, syncThreads: false },
            )
            .catch(() => {});
        }
        setSidebarViewMode("bots");
        if (targetConversationId) {
          setBotvisDraftConversation(bot.id, false);
          selectBotvisConversation(bot.id, targetConversationId);
        }
        selectBotvisBot(bot.id);
        await navigate({ to: "/$", params: { _splat: "botvis" } });
      },
    });
  }

  const silentConversationIds = getSilentScheduleConversationIds();
  for (const conv of conversations) {
    if (silentConversationIds.has(conv.id)) continue;
    const title = conv.title.trim();
    if (!title) continue;
    const ownerBotId = conv.botId ?? DEFAULT_BOT_ID;
    const ownerBot = botById.get(ownerBotId);
    const botLabel = ownerBot?.name ?? t("Bot", "Bot");
    items.push({
      id: `botvis:conversation:${conv.id}`,
      groupId: "botvis:conversations",
      groupLabel: t("Bot Conversations", "Bot 会话"),
      title,
      description: botLabel,
      searchTerms: [
        title,
        botLabel,
        conv.id,
        "conversation",
        "session",
        "chat",
        "bot",
        "会话",
        "对话",
      ].filter((term) => term.length > 0),
      icon: <MessageSquareIcon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        setSidebarViewMode("bots");
        setBotvisDraftConversation(ownerBotId, false);
        selectBotvisBot(ownerBotId);
        selectBotvisConversation(ownerBotId, conv.id);
        await navigate({ to: "/$", params: { _splat: "botvis" } });
      },
    });
  }

  for (const schedule of schedules) {
    const name = schedule.name.trim();
    if (!name) continue;
    const ownerBot = botById.get(schedule.botId);
    const descParts = [
      ownerBot?.name ?? t("Bot", "Bot"),
      schedule.cron,
      ...(schedule.enabled ? [] : [t("Paused", "已暂停")]),
    ].filter((part) => part.length > 0);
    items.push({
      id: `botvis:schedule:${schedule.id}`,
      groupId: "botvis:schedules",
      groupLabel: t("Schedules", "定时任务"),
      title: name,
      description: descParts.join(" · "),
      searchTerms: [
        name,
        schedule.promptTemplate,
        schedule.cron,
        ownerBot?.name ?? "",
        schedule.id,
        "schedule",
        "cron",
        "timer",
        "automation",
        "定时任务",
        "计划任务",
      ].filter((term) => term.length > 0),
      icon: <CalendarClockIcon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        openBotvisScheduleDrawer(schedule.id);
        await navigate({ to: "/$", params: { _splat: "schedules" } });
      },
    });
  }

  const taskUnreadCount = getSidebarViewUnreadCounts().tasks.unread;

  items.push(
    {
      id: "botvis:action:new-bot",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("New Bot", "新建 Bot"),
      description: t("Create a new Bot workspace", "创建一个新的 Bot"),
      searchTerms: ["new bot", "create bot", "add bot", "新建 bot", "创建 bot", "机器人"],
      icon: <PlusIcon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        openBotvisCreateDialog();
        await navigate({ to: "/$", params: { _splat: "botvis" } });
      },
    },
    {
      id: "botvis:action:session-center",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Open Session Center", "打开会话中心"),
      description: t(
        "View active, pending, project-grouped, and Bot-grouped sessions side by side",
        "打开二级侧栏会话中心，按最近、项目或 Bot 浏览与新建会话",
      ),
      searchTerms: [
        "session center",
        "会话中心",
        "secondary sidebar",
        "二级侧栏",
        "active sessions",
        "运行中",
        "待我处理",
      ],
      icon: <MessagesSquareIcon className={ICON_CLASS} />,
      run: () => {
        openSessionCenter();
      },
    },
    {
      id: "botvis:action:all-sessions",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("All Sessions", "所有会话"),
      description: t(
        "Search and filter full session and scheduled run history across Bots and projects",
        "按关键词、时间、项目、Bot 与来源检索所有历史会话与执行记录",
      ),
      searchTerms: [
        "recent sessions",
        "最近会话",
        "all sessions",
        "sessions",
        "conversations",
        "bot chats",
        "projects",
        "schedules",
        "unread",
        "全部会话",
        "所有会话",
        "会话列表",
        "项目会话",
        "定时任务",
      ],
      icon: <MessagesSquareIcon className={ICON_CLASS} />,
      run: () => {
        openBotvisAllSessionsPage();
      },
    },
    {
      id: "botvis:page:bot-store",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Open AI App Store", "打开 AI 应用商店"),
      description: t(
        "Browse official & certified AI apps and suites, or publish your own",
        "浏览官方与认证开发者 AI 应用与多角色套件，或上架自建应用",
      ),
      searchTerms: [
        "store",
        "app store",
        "ai apps",
        "bot store",
        "marketplace",
        "ai 应用",
        "应用商店",
        "商城",
        "bot 商城",
        "商店",
        "市场",
      ],
      icon: <StoreIcon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        await navigate({ to: "/$", params: { _splat: "bot-store" } });
      },
    },
    {
      id: "botvis:page:developer-center",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Open Developer Center", "打开开发者中心"),
      description: t(
        "View published AI app installs, reliability metrics, and sanitized issue reports",
        "查看已上架 AI 应用的安装量、可用率指标与脱敏异常问题单",
      ),
      searchTerms: [
        "developer",
        "developer center",
        "analytics",
        "issues",
        "telemetry",
        "开发者",
        "开发者中心",
        "统计",
        "异常",
        "问题单",
      ],
      icon: <BarChart3Icon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        await navigate({ to: "/$", params: { _splat: "developer-center" } });
      },
    },
    {
      id: "botvis:action:publish-bot-store",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Publish AI App to Store (/publish-bot)", "上架 AI 应用到商店 (/publish-bot)"),
      description: t(
        "Start /publish-bot in chat to sanitize, draft bilingual copy, and submit",
        "在对话中触发 /publish-bot，由 Botvis 自动脱敏、生成双语文案并提审上架",
      ),
      searchTerms: [
        "publish-bot",
        "/publish-bot",
        "publish",
        "store",
        "bot store",
        "上架",
        "发布",
        "商城",
        "提审",
      ],
      icon: <CloudUploadIcon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        const currentStore = getBotvisStoreSnapshot();
        const targetBotId =
          currentStore.selectedBotId ??
          currentStore.bots.find((b) => b.id === DEFAULT_BOT_ID)?.id ??
          currentStore.bots[0]?.id ??
          DEFAULT_BOT_ID;
        quoteBotvisAssetInComposer({
          botId: targetBotId,
          conversationId: currentStore.selectedConversationByBot[targetBotId] ?? null,
          assetId: "slash-publish-bot",
          draftText: "/publish-bot ",
        });
        setSidebarViewMode("bots");
        setBotvisWorkspaceMode("bot");
        await navigate({ to: "/$", params: { _splat: "botvis" } });
      },
    },
    {
      id: "botvis:action:update-bot-store",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t(
        "Update Published AI App Version (/update-bot)",
        "更新已上架 AI 应用版本 (/update-bot)",
      ),
      description: t(
        "Start /update-bot in chat to diff changes, bump SemVer, and submit",
        "在对话中触发 /update-bot，自动对比线上差异、推荐版本号并提交新版",
      ),
      searchTerms: [
        "update-bot",
        "/update-bot",
        "update",
        "release",
        "bump",
        "store",
        "更新",
        "发新版",
        "升级",
        "版本",
        "商城",
      ],
      icon: <ArrowUpCircleIcon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        const currentStore = getBotvisStoreSnapshot();
        const targetBotId =
          currentStore.selectedBotId ??
          currentStore.bots.find((b) => b.id === DEFAULT_BOT_ID)?.id ??
          currentStore.bots[0]?.id ??
          DEFAULT_BOT_ID;
        quoteBotvisAssetInComposer({
          botId: targetBotId,
          conversationId: currentStore.selectedConversationByBot[targetBotId] ?? null,
          assetId: "slash-update-bot",
          draftText: "/update-bot ",
        });
        setSidebarViewMode("bots");
        setBotvisWorkspaceMode("bot");
        await navigate({ to: "/$", params: { _splat: "botvis" } });
      },
    },
    {
      id: "botvis:session-center:saved",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Open Read Later shelf", "打开稍后看"),
      description: t(
        "View replies you saved to read in detail later",
        "查看手动标记并留待细看的 AI 回复",
      ),
      searchTerms: ["read later", "saved", "bookmark", "稍后看", "待读", "收藏", "标记"],
      icon: <BookmarkIcon className={ICON_CLASS} />,
      run: async () => {
        openSessionCenter({ groupingMode: "recent", activeShelf: "saved" });
      },
    },
    {
      id: "botvis:session-center:past",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Open Recently Viewed replies", "打开最近看过"),
      description: t(
        "Find replies you glanced at earlier by snippet",
        "按查看时间与回复原文找回刚才看过的会话",
      ),
      searchTerms: ["recently viewed", "history", "past", "最近看过", "刚才看过", "回看"],
      icon: <HistoryIcon className={ICON_CLASS} />,
      run: async () => {
        openSessionCenter({ groupingMode: "recent", activeShelf: "past" });
      },
    },
    {
      id: "botvis:page:inbox",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Open Inbox", "打开决策收件箱"),
      searchTerms: [
        "inbox",
        "tasks",
        "notifications",
        "proposal",
        "finding",
        "收件箱",
        "任务",
        "提案",
      ],
      icon: <InboxIcon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        await navigate({ to: "/$", params: { _splat: "inbox" } });
      },
    },
    {
      id: "botvis:page:tasks-sidebar",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Switch Sidebar to Tasks View", "切换到任务视图"),
      description: t(
        "View all scheduled execution records and timers",
        "统一查看所有定时任务的执行记录与状态",
      ),
      searchTerms: [
        "tasks",
        "runs",
        "schedules",
        "history",
        "cron",
        "任务视图",
        "定时任务",
        "执行记录",
      ],
      icon: <CalendarClockIcon className={ICON_CLASS} />,
      run: async () => {
        if (getClientSettings().sidebarViewSwitcherEnabled) {
          setSidebarViewMode("tasks");
        } else {
          openSessionCenter({ groupingMode: "tasks", statusFilter: "all" });
        }
      },
    },
    ...(taskUnreadCount > 0
      ? [
          {
            id: "botvis:action:clear-tasks-alerts",
            groupId: "botvis:features",
            groupLabel: t("Botvis", "Botvis 功能"),
            title: t("Clear Tasks View Alerts", "一键清空任务视图提醒"),
            description: t(
              taskUnreadCount === 1
                ? "Mark 1 unread task run as read"
                : `Mark ${taskUnreadCount} unread task runs as read`,
              `将 ${taskUnreadCount} 条未读任务执行记录标为已读`,
            ),
            searchTerms: [
              "clear",
              "alerts",
              "reminders",
              "unread",
              "read",
              "tasks",
              "清空提醒",
              "一键清空",
              "清除提醒",
              "标记已读",
              "任务视图",
            ],
            icon: <CheckCheckIcon className={ICON_CLASS} />,
            run: async () => {
              invokeClearTaskRunAlerts();
            },
          } satisfies ExperimentalWebCommandPaletteItem,
        ]
      : []),
    {
      id: "botvis:page:schedules",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Open Schedules", "打开定时任务"),
      searchTerms: ["schedules", "cron", "timer", "automation", "定时任务", "计划任务"],
      icon: <CalendarClockIcon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        await navigate({ to: "/$", params: { _splat: "schedules" } });
      },
    },
    {
      id: "botvis:page:approvals",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Open Approvals", "打开审批中心"),
      searchTerms: ["approvals", "ops", "permissions", "审批", "授权"],
      icon: <ShieldCheckIcon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        await navigate({ to: "/$", params: { _splat: "approvals" } });
      },
    },
    {
      id: "botvis:page:portfolio",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Open Portfolio", "打开项目全景"),
      searchTerms: ["portfolio", "projects", "overview", "项目全景", "项目总览"],
      icon: <FolderKanbanIcon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        await navigate({ to: "/$", params: { _splat: "portfolio" } });
      },
    },
    {
      id: "botvis:page:connectors",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Open Connectors (MCP)", "打开连接器（MCP 服务）"),
      description: t(
        "View all official built-in and locally installed MCP servers",
        "统一查看官方内置能力与本机已感知的全部 MCP 服务",
      ),
      searchTerms: ["connectors", "mcp", "servers", "tools", "plugins", "连接器", "服务", "工具"],
      icon: <PlugIcon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        await navigate({ to: "/$", params: { _splat: "connectors" } });
      },
    },
    {
      id: "botvis:page:vault",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Open Secret Vault", "打开密钥库"),
      searchTerms: ["vault", "secrets", "credentials", "keys", "密钥", "凭据"],
      icon: <KeyRoundIcon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        await navigate({ to: "/$", params: { _splat: "vault" } });
      },
    },
    {
      id: "botvis:page:asset-hub",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Open Data Hub", "打开数据中心"),
      searchTerms: [
        "asset",
        "assets",
        "hub",
        "pah",
        "media",
        "packages",
        "staging",
        "data hub",
        "数据表",
        "数据中心",
        "资产中心",
        "资产库",
        "待归档",
        "素材",
        "内容包",
      ],
      icon: <FolderArchiveIcon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        await navigate({ to: "/$", params: { _splat: "assets" } });
      },
    } satisfies ExperimentalWebCommandPaletteItem,
    {
      id: "botvis:page:ontology",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Open Ontology & Memory", "打开知识本体与记忆"),
      searchTerms: ["ontology", "memory", "knowledge", "graph", "知识", "记忆", "本体"],
      icon: <BrainCircuitIcon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        await navigate({ to: "/$", params: { _splat: "ontology" } });
      },
    },
    {
      id: "botvis:page:feedback",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Feedback & Support", "反馈与联系客服"),
      searchTerms: [
        "feedback",
        "support",
        "bug",
        "wecom",
        "wechat",
        "qr",
        "help",
        "反馈",
        "客服",
        "企业微信",
        "二维码",
        "联系",
      ],
      icon: <MessageSquareHeartIcon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        await navigate({ to: "/$", params: { _splat: "feedback" } });
      },
    },
    {
      id: "botvis:action:welcome-onboarding",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Sign in & Claim 500 Free Credits (¥5)", "登录领 500 体验积分（¥5）"),
      searchTerms: [
        "login",
        "sign in",
        "onboarding",
        "credits",
        "500",
        "codex",
        "登录",
        "引导",
        "积分",
      ],
      icon: <GiftIcon className={ICON_CLASS} />,
      run: async () => {
        openBotvisWelcomeOnboarding();
      },
    },
    {
      id: "botvis:action:topup-credits",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Top Up Botvis Credits", "客户端内充值积分"),
      searchTerms: ["credits", "billing", "recharge", "topup", "wallet", "充值", "积分", "套餐"],
      icon: <CoinsIcon className={ICON_CLASS} />,
      run: async () => {
        openBotvisCreditTopupModal();
      },
    },
    {
      id: "botvis:page:proactive-assistant",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Proactive Assistant Settings", "主动助手设置"),
      description: t(
        "Manage open loops, long-term goals, quiet hours, and privacy rules",
        "管理待跟进事项、长期目标、免打扰时间与隐私范围",
      ),
      searchTerms: [
        "proactive",
        "reminder",
        "open loop",
        "assistant",
        "主动助手",
        "主动提醒",
        "主动通知",
        "待跟进",
      ],
      icon: <SparklesIcon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        openBotvisBotSettings(DEFAULT_BOT_ID, "proactive");
        await navigate({ to: "/$", params: { _splat: "botvis" } });
      },
    },
    {
      id: "botvis:action:proactive-analyze",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Run Proactive Analysis Now", "立即执行主动助手分析"),
      searchTerms: ["proactive", "analyze", "主动分析", "立即分析", "检查遗漏"],
      icon: <SparklesIcon className={ICON_CLASS} />,
      run: async ({ navigate }) => {
        const api = createBotvisApiClient({ baseUrl });
        await api.runProactiveAnalysis({
          botId: DEFAULT_BOT_ID,
          passKind: "manual",
          forceDeliver: true,
          locale,
        });
        selectBotvisBot(DEFAULT_BOT_ID);
        setBotvisWorkspaceMode("bot");
        await navigate({ to: "/$", params: { _splat: "botvis" } });
      },
    },
  );

  return items;
}

export function subscribeBotvisCommandPaletteItems(
  context: ExperimentalWebCommandPaletteContext,
  onChange: () => void,
): () => void {
  const baseUrl = resolveBaseUrl(context);
  const unsubscribeStore = subscribeBotvisStore(onChange);
  const unsubscribeTaskReadState = subscribeTaskRunReadState(onChange);
  const unsubscribeSidebarUnread = subscribeSidebarViewUnreadCounts(onChange);
  const unsubscribeAssetHubEnabled = subscribeSidebarAssetHubEnabled(onChange);
  const unsubscribeSilentSchedules = subscribeSilentScheduleTargets(onChange);
  remoteDataListeners.add(onChange);
  refreshRemoteData(baseUrl);
  return () => {
    unsubscribeStore();
    unsubscribeTaskReadState();
    unsubscribeSidebarUnread();
    unsubscribeAssetHubEnabled();
    unsubscribeSilentSchedules();
    remoteDataListeners.delete(onChange);
  };
}
