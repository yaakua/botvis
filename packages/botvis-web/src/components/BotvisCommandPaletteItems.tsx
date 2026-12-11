import type { Conversation, Schedule } from "@botvis/contracts";
import {
  BrainCircuitIcon,
  CalendarClockIcon,
  FolderKanbanIcon,
  InboxIcon,
  KeyRoundIcon,
  MessageSquareIcon,
  PlusIcon,
  ShieldCheckIcon,
} from "lucide-react";

import { setSidebarViewMode } from "~/sidebarViewMode/sidebarViewMode";
import type {
  ExperimentalWebCommandPaletteContext,
  ExperimentalWebCommandPaletteItem,
} from "../../../../apps/web/src/product/WebFeature.ts";
import { createBotvisApiClient, type BotRosterItem } from "../api.ts";
import {
  getBotvisStoreSnapshot,
  markBotvisBotReadOptimistic,
  openBotvisCreateDialog,
  openBotvisScheduleDrawer,
  selectBotvisBot,
  selectBotvisConversation,
  subscribeBotvisStore,
} from "../context/BotvisContext.tsx";
import { normalizeBotvisLocale } from "../i18n.ts";
import { BotvisBotAvatar } from "./BotvisBotAvatar.tsx";
import {
  isBotCompletionUnread,
  resolveBotCharacterState,
  resolveBotSidebarStatus,
  resolveMarkReadTimestamp,
  sortBotsByRecentActivity,
} from "./BotvisSidebarSection.logic.ts";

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
  isUnread: boolean,
): string | undefined {
  const parts: string[] = [];
  if (bot.customRoleLabel?.trim()) {
    parts.push(bot.customRoleLabel.trim());
  } else if (bot.description?.trim()) {
    parts.push(bot.description.trim());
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
  const isZh = normalizeBotvisLocale(context.locale) === "zh";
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
    const description = buildBotDescription(bot, t, isUnread);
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
        const unreadNow = isBotCompletionUnread(bot, currentStore.localBotReadState[bot.id]);
        const hasUnreadOverride = currentStore.localBotReadState[bot.id]?.mode === "unread";
        if (unreadNow || hasUnreadOverride) {
          const readAt = resolveMarkReadTimestamp(bot.lastCompletedAt);
          markBotvisBotReadOptimistic(bot.id, readAt);
          void createBotvisApiClient({ baseUrl })
            .markBotRead(bot.id, { readAt })
            .catch(() => {});
        }
        setSidebarViewMode("bots");
        selectBotvisBot(bot.id);
        await navigate({ to: "/$", params: { _splat: "botvis" } });
      },
    });
  }

  for (const conv of conversations) {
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
      id: "botvis:page:inbox",
      groupId: "botvis:features",
      groupLabel: t("Botvis", "Botvis 功能"),
      title: t("Open Inbox", "打开收件箱"),
      searchTerms: ["inbox", "tasks", "notifications", "收件箱", "任务"],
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
        setSidebarViewMode("tasks");
      },
    },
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
  );

  return items;
}

export function subscribeBotvisCommandPaletteItems(
  context: ExperimentalWebCommandPaletteContext,
  onChange: () => void,
): () => void {
  const baseUrl = resolveBaseUrl(context);
  const unsubscribeStore = subscribeBotvisStore(onChange);
  remoteDataListeners.add(onChange);
  refreshRemoteData(baseUrl);
  return () => {
    unsubscribeStore();
    remoteDataListeners.delete(onChange);
  };
}
