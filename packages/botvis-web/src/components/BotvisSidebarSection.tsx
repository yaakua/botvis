import { useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  CircleDotIcon,
  Loader2Icon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";

import { SidebarCompactTooltip, useSidebarCompact } from "~/adaptiveSidebar/adaptiveSidebar";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "~/components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import type { BotRosterItem } from "../api.ts";
import { BotvisBotAvatar } from "./BotvisBotAvatar.tsx";
import {
  isBotCompletionUnread,
  resolveBotCharacterState,
  resolveBotSidebarPreview,
  resolveBotSidebarStatus,
  resolveMarkReadTimestamp,
  sortBotsByRecentActivity,
} from "./BotvisSidebarSection.logic.ts";
import {
  markBotvisBotReadOptimistic,
  markBotvisBotUnreadOptimistic,
  openBotvisCreateDialog,
  selectBotvisBot,
  useBotvisApi,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";

const DEFAULT_BOT_ID = "bot-default";
const PINNED_BOTS_STORAGE_KEY = "botvis:pinned-bots";

function normalizePinnedBotIds(ids: ReadonlyArray<string>): string[] {
  const seen = new Set<string>([DEFAULT_BOT_ID]);
  const result = [DEFAULT_BOT_ID];
  for (const id of ids) {
    if (typeof id === "string" && id.length > 0 && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

function readStoredPinnedBotIds(): string[] {
  if (typeof window === "undefined") return [DEFAULT_BOT_ID];
  try {
    const raw = window.localStorage.getItem(PINNED_BOTS_STORAGE_KEY);
    if (!raw) return [DEFAULT_BOT_ID];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return normalizePinnedBotIds(parsed);
    }
  } catch {
    // Ignore storage read failures.
  }
  return [DEFAULT_BOT_ID];
}

function writeStoredPinnedBotIds(ids: ReadonlyArray<string>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      PINNED_BOTS_STORAGE_KEY,
      JSON.stringify(normalizePinnedBotIds(ids)),
    );
  } catch {
    // Ignore storage write failures.
  }
}

function BotActivityDot({
  kind,
  className = "",
  label,
}: {
  readonly kind: "running" | "waiting";
  readonly className?: string;
  readonly label?: string | null;
}) {
  const haloClass = kind === "running" ? "bg-emerald-400/75" : "bg-amber-400/75";
  const dotClass = kind === "running" ? "bg-emerald-500" : "bg-amber-500";
  return (
    <span
      aria-label={label ?? undefined}
      aria-hidden={label ? undefined : true}
      className={`relative inline-flex size-2 shrink-0 items-center justify-center ${className}`}
    >
      <span
        className={`absolute inline-flex size-full rounded-full opacity-75 motion-safe:animate-ping ${haloClass}`}
      />
      <span className={`relative inline-flex size-2 rounded-full ${dotClass}`} />
    </span>
  );
}

export function BotvisSidebarSection() {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const compact = useSidebarCompact();
  const { bots, localBotReadState, selectedBotId, workspaceMode } = useBotvisStore();
  const t = useBotvisText();

  const [pinnedIds, setPinnedIds] = useState<string[]>(() => readStoredPinnedBotIds());
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  const markReadNow = (bot: BotRosterItem | undefined) => {
    if (!bot) return;
    const isUnread = isBotCompletionUnread(bot, localBotReadState[bot.id]);
    const hasUnreadOverride = localBotReadState[bot.id]?.mode === "unread";
    if (!isUnread && !hasUnreadOverride) return;
    const readAt = resolveMarkReadTimestamp(bot.lastCompletedAt);
    markBotvisBotReadOptimistic(bot.id, readAt);
    void api.markBotRead(bot.id, { readAt }).catch(() => {});
  };

  const markUnreadNow = (bot: BotRosterItem) => {
    if (!bot.lastCompletedAt) return;
    markBotvisBotUnreadOptimistic(bot.id, bot.lastCompletedAt);
    void api.markBotRead(bot.id, { unread: true }).catch(() => {});
  };

  const openBot = (botId: string) => {
    const clickedBot = bots.find((entry) => entry.id === botId);
    markReadNow(clickedBot);
    selectBotvisBot(botId);
    if (pathname !== "/botvis") {
      void navigate({ to: "/$", params: { _splat: "botvis" } });
    }
  };

  const createBot = () => {
    openBotvisCreateDialog();
    if (pathname !== "/botvis") {
      void navigate({ to: "/$", params: { _splat: "botvis" } });
    }
  };

  const togglePin = (botId: string) => {
    if (botId === DEFAULT_BOT_ID) return;
    setPinnedIds((prev) => {
      const next = normalizePinnedBotIds(
        prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId],
      );
      writeStoredPinnedBotIds(next);
      return next;
    });
  };

  const isOnBotWorkspace = pathname === "/botvis" && workspaceMode === "bot";

  const filteredBots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return bots;
    return bots.filter((bot) => {
      const haystack = [
        bot.name,
        bot.description ?? "",
        bot.customRoleLabel ?? "",
        bot.lastMessagePreview ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [bots, searchQuery]);

  const { pinnedBots, listBots } = useMemo(() => {
    const normalizedPinned = normalizePinnedBotIds(pinnedIds);
    const pinnedSet = new Set(normalizedPinned);
    const pinned: BotRosterItem[] = [];
    const rest: BotRosterItem[] = [];
    for (const bot of filteredBots) {
      if (pinnedSet.has(bot.id)) {
        pinned.push(bot);
      } else {
        rest.push(bot);
      }
    }
    pinned.sort((a, b) => normalizedPinned.indexOf(a.id) - normalizedPinned.indexOf(b.id));
    return {
      pinnedBots: pinned,
      listBots: sortBotsByRecentActivity(rest, (bot) =>
        isBotCompletionUnread(bot, localBotReadState[bot.id]),
      ),
    };
  }, [filteredBots, localBotReadState, pinnedIds]);

  const orderedCompactBots = useMemo(() => {
    const normalizedPinned = normalizePinnedBotIds(pinnedIds);
    const pinnedSet = new Set(normalizedPinned);
    const pinned: BotRosterItem[] = [];
    const rest: BotRosterItem[] = [];
    for (const bot of bots) {
      if (pinnedSet.has(bot.id)) {
        pinned.push(bot);
      } else {
        rest.push(bot);
      }
    }
    pinned.sort((a, b) => normalizedPinned.indexOf(a.id) - normalizedPinned.indexOf(b.id));
    return [
      ...pinned,
      ...sortBotsByRecentActivity(rest, (bot) =>
        isBotCompletionUnread(bot, localBotReadState[bot.id]),
      ),
    ];
  }, [bots, localBotReadState, pinnedIds]);

  if (compact) {
    return (
      <div className="flex flex-col items-center gap-1 py-1" data-botvis-sidebar-bots="">
        <SidebarMenu>
          {orderedCompactBots.map((bot) => {
            const active = isOnBotWorkspace && selectedBotId === bot.id;
            const isUnread = isBotCompletionUnread(bot, localBotReadState[bot.id]);
            const status = resolveBotSidebarStatus(bot, t, { isUnread });
            const tooltipLabel = status.compactLabel
              ? `${bot.name} · ${status.compactLabel}`
              : bot.name;
            return (
              <SidebarMenuItem key={bot.id}>
                <SidebarCompactTooltip label={tooltipLabel}>
                  <SidebarMenuButton
                    data-track={`nav.bot.${bot.id}`}
                    data-bot-status={status.kind}
                    isActive={active}
                    size="icon"
                    onClick={() => openBot(bot.id)}
                  >
                    <span className="relative inline-flex items-center justify-center">
                      <BotvisBotAvatar
                        avatar={bot.avatar}
                        botId={bot.id}
                        state={resolveBotCharacterState(bot)}
                        size={24}
                        decorative
                      />
                      {status.kind === "running" || status.kind === "waiting" ? (
                        <BotActivityDot
                          kind={status.kind}
                          className="absolute -top-0.5 -right-0.5 ring-2 ring-sidebar rounded-full"
                        />
                      ) : status.kind === "attention" ? (
                        <span
                          aria-hidden="true"
                          className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-[var(--botvis-signal,#e54826)] ring-2 ring-sidebar"
                        />
                      ) : status.kind === "unread" ? (
                        <span
                          aria-hidden="true"
                          className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-sky-500 ring-2 ring-sidebar"
                        />
                      ) : null}
                    </span>
                  </SidebarMenuButton>
                </SidebarCompactTooltip>
              </SidebarMenuItem>
            );
          })}
          <SidebarMenuItem>
            <SidebarCompactTooltip label={t("New Bot", "新建 Bot")}>
              <SidebarMenuButton data-track="nav.botvis.new_bot" size="icon" onClick={createBot}>
                <PlusIcon className="size-4 text-sidebar-muted-foreground" />
              </SidebarMenuButton>
            </SidebarCompactTooltip>
          </SidebarMenuItem>
        </SidebarMenu>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col gap-3 px-1 pb-2" data-botvis-sidebar-bots="">
      {/* Top action bar: Search + Create (Grok Bot style) */}
      <div className="flex items-center justify-end gap-1.5 px-1 pt-0.5">
        {searchOpen ? (
          <div className="flex h-8 flex-1 items-center gap-1.5 rounded-full border border-sidebar-border bg-sidebar-row-hover/50 px-2.5">
            <SearchIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setSearchQuery("");
                  setSearchOpen(false);
                }
              }}
              placeholder={t("Search Bots...", "搜索 Bot...")}
              aria-label={t("Search Bots", "搜索 Bot")}
              className="min-w-0 flex-1 bg-transparent text-xs text-sidebar-foreground placeholder:text-sidebar-muted-foreground focus:outline-none"
            />
            <button
              type="button"
              aria-label={t("Close search", "关闭搜索")}
              onClick={() => {
                setSearchQuery("");
                setSearchOpen(false);
              }}
              className="inline-flex size-4 cursor-pointer items-center justify-center rounded-full text-sidebar-muted-foreground hover:text-sidebar-foreground"
            >
              <XIcon className="size-3" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            aria-label={t("Search Bots", "搜索 Bot")}
            data-track="sidebar.botvis.search"
            onClick={() => {
              setSearchOpen(true);
              queueMicrotask(() => searchInputRef.current?.focus());
            }}
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full border border-sidebar-border/80 bg-sidebar-row-hover/40 text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
          >
            <SearchIcon className="size-3.5" />
          </button>
        )}

        <button
          type="button"
          aria-label={t("New Bot", "新建 Bot")}
          data-testid="botvis-sidebar-new-bot"
          data-track="sidebar.botvis.new_bot"
          onClick={createBot}
          className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-sidebar-border/80 bg-sidebar-row-hover/40 text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
        >
          <PlusIcon className="size-4" />
        </button>
      </div>

      {/* Pinned Bots Grid (3 columns, Grok Bot style) */}
      {pinnedBots.length > 0 ? (
        <div className="grid grid-cols-3 gap-1.5" data-botvis-pinned-grid="">
          {pinnedBots.map((bot) => {
            const active = isOnBotWorkspace && selectedBotId === bot.id;
            const isUnread = isBotCompletionUnread(bot, localBotReadState[bot.id]);
            const status = resolveBotSidebarStatus(bot, t, { isUnread });
            const isDefaultBot = bot.id === DEFAULT_BOT_ID;
            const accessibleLabel = status.fullLabel
              ? `${bot.name} · ${status.fullLabel}`
              : bot.name;

            return (
              <div key={bot.id} className="group relative">
                <button
                  type="button"
                  aria-label={accessibleLabel}
                  data-track={`nav.bot.${bot.id}`}
                  data-bot-status={status.kind}
                  data-active={active ? "true" : undefined}
                  onClick={() => openBot(bot.id)}
                  className={`flex w-full cursor-pointer flex-col items-center gap-1 rounded-xl px-1.5 py-2 text-center transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    active
                      ? "bg-sidebar-row-active text-sidebar-foreground"
                      : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  }`}
                >
                  <div className="relative flex size-11 items-center justify-center">
                    <BotvisBotAvatar
                      avatar={bot.avatar}
                      botId={bot.id}
                      state={resolveBotCharacterState(bot)}
                      size={44}
                      decorative
                    />
                    {status.kind === "running" ? (
                      <BotActivityDot
                        kind="running"
                        label={status.fullLabel}
                        className="absolute top-0 right-0 rounded-full ring-2 ring-sidebar"
                      />
                    ) : status.kind === "waiting" ? (
                      <BotActivityDot
                        kind="waiting"
                        label={status.fullLabel}
                        className="absolute top-0 right-0 rounded-full ring-2 ring-sidebar"
                      />
                    ) : status.kind === "attention" ? (
                      <span
                        aria-label={status.fullLabel ?? undefined}
                        className="absolute top-0 right-0 flex min-w-4 items-center justify-center rounded-full bg-[var(--botvis-signal,#e54826)] px-1 font-mono text-[9px] font-semibold text-white ring-2 ring-sidebar"
                      >
                        {status.count}
                      </span>
                    ) : status.kind === "unread" ? (
                      <span
                        aria-label={status.fullLabel ?? undefined}
                        className="absolute top-0 right-0 size-2.5 rounded-full bg-sky-500 ring-2 ring-sidebar"
                      />
                    ) : null}
                  </div>
                  <span
                    className={`w-full truncate text-[11px] leading-tight ${
                      status.kind === "unread"
                        ? "font-semibold text-sidebar-foreground"
                        : "font-medium"
                    }`}
                  >
                    {bot.name}
                  </span>
                  {status.kind === "running" || status.kind === "waiting" ? (
                    <span
                      className={`inline-flex max-w-full items-center gap-1 truncate text-[10px] leading-tight font-medium ${
                        status.kind === "running"
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-amber-600 dark:text-amber-400"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`size-1.5 shrink-0 rounded-full motion-safe:animate-pulse ${
                          status.kind === "running" ? "bg-emerald-500" : "bg-amber-500"
                        }`}
                      />
                      <span className="truncate">{status.compactLabel}</span>
                    </span>
                  ) : status.kind === "unread" ? (
                    <span className="inline-flex max-w-full items-center gap-1 truncate text-[10px] leading-tight font-medium text-sky-600 dark:text-sky-400">
                      <span
                        aria-hidden="true"
                        className="size-1.5 shrink-0 rounded-full bg-sky-500"
                      />
                      <span className="truncate">{status.compactLabel}</span>
                    </span>
                  ) : null}
                </button>

                {!isDefaultBot ? (
                  <button
                    type="button"
                    aria-label={t("Unpin Bot", "取消置顶")}
                    onClick={(e) => {
                      e.stopPropagation();
                      togglePin(bot.id);
                    }}
                    className="absolute top-1 right-1 hidden size-5 cursor-pointer items-center justify-center rounded-full bg-sidebar/90 text-sidebar-muted-foreground transition-colors group-hover:inline-flex hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <PinOffIcon className="size-2.5" />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {/* Remaining Bots List (avatar + name + latest message snippet) */}
      {listBots.length > 0 ? (
        <div className="flex flex-col gap-0.5" data-botvis-bot-list="">
          {listBots.map((bot) => {
            const active = isOnBotWorkspace && selectedBotId === bot.id;
            const isUnread = isBotCompletionUnread(bot, localBotReadState[bot.id]);
            const status = resolveBotSidebarStatus(bot, t, { isUnread });
            const canMarkUnread =
              !isUnread &&
              status.kind !== "running" &&
              status.kind !== "waiting" &&
              Boolean(bot.lastCompletedAt);
            const preview = resolveBotSidebarPreview(
              bot,
              t("Ready to chat...", "已就绪，点击开始对话..."),
            );
            const accessibleLabel = status.fullLabel
              ? `${bot.name} · ${status.fullLabel}`
              : bot.name;

            return (
              <div key={bot.id} className="group relative flex items-center">
                <button
                  type="button"
                  aria-label={accessibleLabel}
                  data-track={`nav.bot.${bot.id}`}
                  data-bot-status={status.kind}
                  data-active={active ? "true" : undefined}
                  onClick={() => openBot(bot.id)}
                  className={`flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-xl px-2 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    active
                      ? "bg-sidebar-row-active text-sidebar-foreground"
                      : "text-sidebar-foreground hover:bg-sidebar-row-hover"
                  }`}
                >
                  <div className="relative flex size-8 shrink-0 items-center justify-center">
                    <BotvisBotAvatar
                      avatar={bot.avatar}
                      botId={bot.id}
                      state={resolveBotCharacterState(bot)}
                      size={32}
                      decorative
                    />
                    {status.kind === "running" ? (
                      <BotActivityDot
                        kind="running"
                        label={status.fullLabel}
                        className="absolute -top-0.5 -right-0.5 rounded-full ring-2 ring-sidebar"
                      />
                    ) : status.kind === "waiting" ? (
                      <BotActivityDot
                        kind="waiting"
                        label={status.fullLabel}
                        className="absolute -top-0.5 -right-0.5 rounded-full ring-2 ring-sidebar"
                      />
                    ) : status.kind === "unread" ? (
                      <span
                        aria-label={status.fullLabel ?? undefined}
                        className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-sky-500 ring-2 ring-sidebar"
                      />
                    ) : null}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span
                        className={`truncate text-[13px] leading-snug text-sidebar-foreground ${
                          status.kind === "unread" ? "font-semibold" : "font-medium"
                        }`}
                      >
                        {bot.name}
                      </span>
                      {status.kind === "running" || status.kind === "waiting" ? (
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] leading-none font-medium transition-opacity group-hover:opacity-0 ${
                            status.kind === "running"
                              ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
                              : "bg-amber-500/12 text-amber-700 dark:text-amber-400"
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`size-1.5 shrink-0 rounded-full motion-safe:animate-pulse ${
                              status.kind === "running" ? "bg-emerald-500" : "bg-amber-500"
                            }`}
                          />
                          <span className="tabular-nums">{status.compactLabel}</span>
                        </span>
                      ) : status.kind === "attention" ? (
                        <span className="shrink-0 font-mono text-[10px] font-medium tabular-nums text-[var(--botvis-signal,#e54826)] transition-opacity group-hover:opacity-0">
                          {status.count}
                        </span>
                      ) : status.kind === "unread" ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-sky-500/12 px-1.5 py-0.5 text-[10px] leading-none font-medium text-sky-700 transition-opacity group-hover:opacity-0 dark:text-sky-400">
                          <span
                            aria-hidden="true"
                            className="size-1.5 shrink-0 rounded-full bg-sky-500"
                          />
                          <span>{status.compactLabel}</span>
                        </span>
                      ) : null}
                    </div>
                    <p
                      className={`flex items-center gap-1 truncate text-[11px] leading-snug ${
                        status.kind === "running"
                          ? "text-emerald-700/90 dark:text-emerald-400/90"
                          : status.kind === "unread"
                            ? "text-sidebar-foreground/85"
                            : "text-sidebar-muted-foreground"
                      }`}
                    >
                      {status.kind === "running" ? (
                        <Loader2Icon
                          aria-hidden="true"
                          className="size-2.5 shrink-0 motion-safe:animate-spin text-emerald-600 dark:text-emerald-400"
                        />
                      ) : null}
                      <span className="min-w-0 truncate">{preview}</span>
                    </p>
                  </div>
                </button>

                <div className="pointer-events-none absolute top-1/2 right-1.5 hidden -translate-y-1/2 items-center gap-0.5 group-hover:pointer-events-auto group-hover:flex">
                  {canMarkUnread ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-label={t("Mark as unread", "标为未读")}
                            data-testid={`botvis-sidebar-mark-unread-${bot.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              markUnreadNow(bot);
                            }}
                            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md bg-sidebar/90 text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                          >
                            <CircleDotIcon className="size-3" />
                          </button>
                        }
                      />
                      <TooltipPopup side="right">{t("Mark as unread", "标为未读")}</TooltipPopup>
                    </Tooltip>
                  ) : null}
                  <button
                    type="button"
                    aria-label={t("Pin Bot", "置顶 Bot")}
                    onClick={(e) => {
                      e.stopPropagation();
                      togglePin(bot.id);
                    }}
                    className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md bg-sidebar/90 text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <PinIcon className="size-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {filteredBots.length === 0 ? (
        <div className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground">
          {searchQuery.trim()
            ? t("No matching Bots", "没有匹配的 Bot")
            : t("No Bots yet. Click + to create one.", "还没有 Bot，点击右上角 + 创建一个。")}
        </div>
      ) : null}
    </div>
  );
}
