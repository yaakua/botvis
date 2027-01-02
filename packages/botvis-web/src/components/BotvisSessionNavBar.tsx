import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  buildSessionQuickSwitchQueue,
  getSkippedQuickSwitchActivityByKey,
  markQuickSwitchThreadSkipped,
  resolveQuickSwitchActivityAtMs,
  resolveQuickSwitchMarkVisitedAt,
  shouldSkipThreadOnQuickSwitch,
  subscribeQuickSwitchSkips,
  type QuickSwitchSessionEntry,
} from "@t3tools/client-runtime/state/session-quick-switch";
import {
  getScheduledTaskThreadKeys,
  getSilentScheduleConversationIds,
  subscribeSilentScheduleTargets,
} from "@t3tools/client-runtime/state/task-run-badges";
import { isScheduleChildConversationId } from "@t3tools/client-runtime/state/workspace-badges";
import { ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, BotIcon, ChevronRightIcon, FolderGit2Icon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useClaimedSidebarThreadKeys } from "~/product/sidebarThreadClaims";
import type { ExperimentalWebChatTopBannerProps } from "~/product/WebFeature";
import { useProjects, useThreadShells } from "~/state/entities";
import {
  makeBotSessionNavKey,
  makeThreadSessionNavKey,
  popSessionNavTo,
  trimSessionNavForCurrent,
  useSessionNavStack,
  type SessionNavEntry,
} from "~/state/sessionNavStack";
import { useUiStateStore } from "~/uiStateStore";

import type { TaskDetailResponse } from "../api.ts";
import {
  markBotvisBotReadOptimistic,
  openBotvisAllSessionsPage,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisWorkspaceMode,
  useBotvisApi,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import {
  extractConversationIdFromHostThreadId,
  extractTaskIdFromHostThreadId,
} from "../scheduledTasksAdapter.ts";
import { useBotvisSharedSnapshot } from "./BotvisThreadIntegration.tsx";
import { ProjectSessionTabs } from "./SessionTabs.tsx";
import { TaskStatusBadge } from "./StatusBadges.tsx";

function entryDisplayLabel(entry: SessionNavEntry): string {
  const title = entry.title.trim();
  const owner = entry.ownerLabel.trim();
  if (owner && title && owner !== title) {
    return `${owner} · ${title}`;
  }
  return title || owner || (entry.kind === "bot" ? "Bot" : "Thread");
}

function pickLaterReadIso(
  a: string | null | undefined,
  b: string | null | undefined,
): string | null {
  const aMs = a ? Date.parse(a) : Number.NaN;
  const bMs = b ? Date.parse(b) : Number.NaN;
  if (Number.isFinite(aMs) && Number.isFinite(bMs)) {
    return bMs > aMs ? (b ?? null) : (a ?? null);
  }
  if (Number.isFinite(bMs)) return b ?? null;
  if (Number.isFinite(aMs)) return a ?? null;
  return null;
}

const RAW_INTERNAL_THREAD_TITLE_RE = /^(?:thread\s+)?botvis:conv:/i;

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

export function BotvisSessionNavBar(props: ExperimentalWebChatTopBannerProps) {
  return (
    <>
      {props.isBotMode ? null : <ProjectSessionTabs {...props} />}
      <SessionNavigation {...props} />
    </>
  );
}

function SessionNavigation(props: ExperimentalWebChatTopBannerProps) {
  const navigate = useNavigate();
  const t = useBotvisText();
  const api = useBotvisApi(props.environmentId);
  const snapshot = useBotvisSharedSnapshot(props.environmentId);
  const botvisStore = useBotvisStore();
  const allThreads = useThreadShells(true);
  const projects = useProjects();
  const claimedThreadKeys = useClaimedSidebarThreadKeys();
  const threadLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const markThreadVisitedStore = useUiStateStore((state) => state.markThreadVisited);
  const silentConversationIds = useSyncExternalStore(
    subscribeSilentScheduleTargets,
    getSilentScheduleConversationIds,
    getSilentScheduleConversationIds,
  );
  const scheduledTaskThreadKeys = useSyncExternalStore(
    subscribeSilentScheduleTargets,
    getScheduledTaskThreadKeys,
    getScheduledTaskThreadKeys,
  );
  const minuteKey = useSyncExternalStore(
    minuteTick.subscribe,
    minuteTick.getSnapshot,
    minuteTick.getSnapshot,
  );
  const nowMs = Date.parse(`${minuteKey}Z`);
  const skippedThreadActivityByKey = useSyncExternalStore(
    subscribeQuickSwitchSkips,
    getSkippedQuickSwitchActivityByKey,
    getSkippedQuickSwitchActivityByKey,
  );
  const navStack = useSessionNavStack();

  const rawThreadId = String(props.threadId ?? "").trim();
  const taskId = useMemo(() => extractTaskIdFromHostThreadId(rawThreadId), [rawThreadId]);
  const hostConvId = useMemo(
    () => extractConversationIdFromHostThreadId(rawThreadId),
    [rawThreadId],
  );

  const [taskDetailState, setTaskDetailState] = useState<{
    readonly taskId: string;
    readonly detail: TaskDetailResponse;
  } | null>(null);
  const [resolvedConvBotState, setResolvedConvBotState] = useState<{
    readonly threadId: string;
    readonly botId: string | null;
    readonly botName: string | null;
  } | null>(null);

  const taskDetail = taskId && taskDetailState?.taskId === taskId ? taskDetailState.detail : null;
  const resolvedConvBotName = (() => {
    if (props.isBotMode || !hostConvId || resolvedConvBotState?.threadId !== rawThreadId) {
      return null;
    }
    if (resolvedConvBotState.botId) {
      const liveBot = snapshot.bots.find((b) => b.id === resolvedConvBotState.botId);
      if (liveBot?.name) return liveBot.name;
    }
    return resolvedConvBotState.botName;
  })();

  const loadTaskDetail = useCallback(async () => {
    if (!taskId) {
      return;
    }
    try {
      const detail = await api.getTaskDetail(taskId);
      setTaskDetailState({ taskId, detail });
    } catch {
      // Ignore transient errors; banner still renders ownership & back stack.
    }
  }, [api, taskId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads dispatched task metadata from the Botvis HTTP API while mounted
  useEffect(() => {
    if (!taskId) {
      return;
    }
    let cancelled = false;
    void api
      .getTaskDetail(taskId)
      .then((detail) => {
        if (cancelled) return;
        setTaskDetailState({ taskId, detail });
      })
      .catch(() => {
        // Ignore transient errors; banner still renders ownership & back stack.
      });
    return () => {
      cancelled = true;
    };
  }, [api, taskId]);

  useBotvisRefreshEffect(loadTaskDetail, props.environmentId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves the owning Bot name for host conversation threads from the Botvis HTTP API while mounted
  useEffect(() => {
    if (props.isBotMode || !hostConvId) {
      return;
    }
    let cancelled = false;
    void api
      .getThreadContext(rawThreadId, null, "timeline")
      .then((ctx) => {
        if (cancelled) return;
        setResolvedConvBotState({
          threadId: rawThreadId,
          botId: ctx.bot?.id ?? null,
          botName: ctx.bot?.name ?? null,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setResolvedConvBotState({ threadId: rawThreadId, botId: null, botName: null });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, hostConvId, props.isBotMode, rawThreadId]);

  const currentKey = useMemo(() => {
    if (props.isBotMode && props.botId) {
      return makeBotSessionNavKey(props.botId, props.conversationId ?? null);
    }
    return makeThreadSessionNavKey(props.environmentId, rawThreadId);
  }, [props.botId, props.conversationId, props.environmentId, props.isBotMode, rawThreadId]);

  const visibleStack = useMemo(
    () => trimSessionNavForCurrent(navStack, currentKey),
    [currentKey, navStack],
  );

  const fallbackParent = useMemo<SessionNavEntry | null>(() => {
    if (visibleStack.length > 0 || !taskDetail) return null;
    const task = taskDetail.task;
    const sourceThreadId =
      typeof task.metadata?.sourceThreadId === "string" && task.metadata.sourceThreadId.trim()
        ? task.metadata.sourceThreadId.trim()
        : null;
    if (sourceThreadId && sourceThreadId !== rawThreadId) {
      const isSourceBotConv = sourceThreadId.startsWith("botvis:conv:");
      if (!isSourceBotConv) {
        return {
          kind: "thread",
          environmentId: props.environmentId,
          threadId: sourceThreadId,
          title: t("Source thread", "源会话"),
          ownerKind: "project",
          ownerLabel: t("Project", "项目"),
        };
      }
    }
    if (task.sourceConversationId) {
      const sourceBot =
        (task.assignedBotId ? snapshot.bots.find((b) => b.id === task.assignedBotId) : undefined) ??
        snapshot.bots[0];
      if (sourceBot) {
        return {
          kind: "bot",
          botId: sourceBot.id,
          conversationId: task.sourceConversationId,
          title: t("Source conversation", "源对话"),
          ownerKind: "bot",
          ownerLabel: sourceBot.name,
        };
      }
    }
    return null;
  }, [props.environmentId, rawThreadId, snapshot.bots, t, taskDetail, visibleStack.length]);

  const ownerInfo = useMemo<{ readonly kind: "bot" | "project"; readonly label: string }>(() => {
    if (props.isBotMode) {
      const matchedBot = props.botId ? snapshot.bots.find((b) => b.id === props.botId) : undefined;
      return {
        kind: "bot",
        label: props.botName?.trim() || matchedBot?.name || t("Bot", "Bot"),
      };
    }
    if (hostConvId) {
      return {
        kind: "bot",
        label: resolvedConvBotName || t("Bot", "Bot"),
      };
    }
    const taskProject = taskDetail?.task.primaryProjectId
      ? snapshot.projects.find((p) => p.id === taskDetail.task.primaryProjectId)
      : undefined;
    return {
      kind: "project",
      label: props.projectName?.trim() || taskProject?.name || t("Project", "项目"),
    };
  }, [
    hostConvId,
    props.botId,
    props.botName,
    props.isBotMode,
    props.projectName,
    resolvedConvBotName,
    snapshot.bots,
    snapshot.projects,
    t,
    taskDetail,
  ]);

  const navigateToEntry = useCallback(
    (entry: SessionNavEntry) => {
      if (entry.kind === "bot") {
        selectBotvisBot(entry.botId);
        if (entry.conversationId) {
          selectBotvisConversation(entry.botId, entry.conversationId);
        }
        setBotvisWorkspaceMode("bot");
        void navigate({ to: "/$", params: { _splat: "botvis" } });
        return;
      }
      void navigate({
        to: "/$environmentId/$threadId",
        params: {
          environmentId: entry.environmentId,
          threadId: ThreadId.make(entry.threadId),
        },
      });
    },
    [navigate],
  );

  const handleBack = useCallback(() => {
    if (visibleStack.length > 0) {
      const target = popSessionNavTo(visibleStack.length - 1);
      if (target) {
        navigateToEntry(target);
      }
      return;
    }
    if (fallbackParent) {
      navigateToEntry(fallbackParent);
    }
  }, [fallbackParent, navigateToEntry, visibleStack.length]);

  const handleJumpToAncestor = useCallback(
    (index: number) => {
      const target = popSessionNavTo(index);
      if (target) {
        navigateToEntry(target);
      }
    },
    [navigateToEntry],
  );

  const botSyncMaps = useMemo(() => {
    const botById = new Map(snapshot.bots.map((bot) => [bot.id, bot] as const));
    const botReadAtByConversationId = new Map<string, string>();
    const botUnreadByConversationId = new Set<string>();
    const disabledConversationIds = new Set<string>();
    const conversationById = new Map(
      botvisStore.conversations.map((conv) => [conv.id, conv] as const),
    );
    const latestConvIdByBotId = new Map<string, { readonly id: string; readonly ms: number }>();
    for (const conv of botvisStore.conversations) {
      if (!conv.botId || conv.archivedAt) continue;
      if (isScheduleChildConversationId(conv.id) || silentConversationIds.has(conv.id)) continue;
      let ms = 0;
      for (const iso of [conv.lastMessageAt, conv.updatedAt, conv.createdAt]) {
        if (!iso) continue;
        const parsed = Date.parse(iso);
        if (Number.isFinite(parsed)) {
          ms = parsed;
          break;
        }
      }
      const prev = latestConvIdByBotId.get(conv.botId);
      if (!prev || ms > prev.ms) {
        latestConvIdByBotId.set(conv.botId, { id: conv.id, ms });
      }
    }
    for (const conv of botvisStore.conversations) {
      if (!conv.botId) continue;
      const bot = botById.get(conv.botId);
      if (!bot) continue;
      if (bot.enabled === false) {
        disabledConversationIds.add(conv.id);
        continue;
      }
      const localOverride = botvisStore.localBotReadState[bot.id];
      const isLatestBotConv = latestConvIdByBotId.get(bot.id)?.id === conv.id;
      if (localOverride?.mode === "unread") {
        if (
          isLatestBotConv &&
          bot.lastCompletedAt &&
          localOverride.targetCompletedAt === bot.lastCompletedAt
        ) {
          botUnreadByConversationId.add(conv.id);
        }
        continue;
      }
      const effectiveReadAt = pickLaterReadIso(
        bot.lastReadAt,
        localOverride?.mode === "read" ? localOverride.readAt : null,
      );
      if (effectiveReadAt) {
        botReadAtByConversationId.set(conv.id, effectiveReadAt);
      }
    }
    return {
      botById,
      conversationById,
      botReadAtByConversationId,
      botUnreadByConversationId,
      disabledConversationIds,
    };
  }, [
    botvisStore.conversations,
    botvisStore.localBotReadState,
    silentConversationIds,
    snapshot.bots,
  ]);

  const currentScopedThreadKey = rawThreadId ? `${props.environmentId}:${rawThreadId}` : null;

  const quickSwitch = useMemo(
    () =>
      buildSessionQuickSwitchQueue({
        environmentId: props.environmentId,
        currentThreadKey: currentScopedThreadKey,
        projects,
        threads: allThreads,
        claimedThreadKeys,
        threadLastVisitedAtById,
        botReadAtByConversationId: botSyncMaps.botReadAtByConversationId,
        botUnreadByConversationId: botSyncMaps.botUnreadByConversationId,
        silentConversationIds,
        disabledConversationIds: botSyncMaps.disabledConversationIds,
        scheduledTaskThreadKeys,
        skippedThreadActivityByKey,
        nowMs,
      }),
    [
      allThreads,
      botSyncMaps.botReadAtByConversationId,
      botSyncMaps.botUnreadByConversationId,
      botSyncMaps.disabledConversationIds,
      claimedThreadKeys,
      currentScopedThreadKey,
      nowMs,
      projects,
      props.environmentId,
      scheduledTaskThreadKeys,
      silentConversationIds,
      skippedThreadActivityByKey,
      threadLastVisitedAtById,
    ],
  );

  const resolveQuickSwitchLabel = useCallback(
    (entry: QuickSwitchSessionEntry): { readonly owner: string; readonly title: string } => {
      if (entry.sourceKind === "bot") {
        const conv =
          entry.conversationId !== null
            ? botSyncMaps.conversationById.get(entry.conversationId)
            : undefined;
        const bot = conv?.botId ? botSyncMaps.botById.get(conv.botId) : undefined;
        const owner = bot?.name ?? t("Bot", "Bot");
        const rawTitle = conv?.title?.trim() || entry.thread.title.trim();
        const title = rawTitle && !RAW_INTERNAL_THREAD_TITLE_RE.test(rawTitle) ? rawTitle : owner;
        return { owner, title };
      }
      const project = projects.find(
        (candidate) =>
          candidate.environmentId === entry.environmentId &&
          candidate.id === entry.thread.projectId,
      );
      const owner = project?.title ?? t("Project", "项目");
      const title = entry.thread.title.trim() || owner;
      return { owner, title };
    },
    [botSyncMaps.botById, botSyncMaps.conversationById, projects, t],
  );

  const handleJumpNextAttention = useCallback(() => {
    const target = quickSwitch.nextAttention;
    if (!target) return;

    const nowIso = new Date().toISOString();
    if (currentScopedThreadKey) {
      const currentThread = allThreads.find(
        (item) => `${item.environmentId}:${item.id}` === currentScopedThreadKey,
      );
      const currentVisitedAt = currentThread
        ? resolveQuickSwitchMarkVisitedAt(currentThread, nowIso)
        : nowIso;
      markThreadVisitedStore(currentScopedThreadKey, currentVisitedAt);
      if (currentThread && shouldSkipThreadOnQuickSwitch(currentThread)) {
        markQuickSwitchThreadSkipped(
          currentScopedThreadKey,
          resolveQuickSwitchActivityAtMs(currentThread),
        );
      }
      if (props.isBotMode && props.botId) {
        markBotvisBotReadOptimistic(props.botId, currentVisitedAt);
      }
    } else if (props.isBotMode && props.botId) {
      markBotvisBotReadOptimistic(props.botId, nowIso);
    }

    const targetVisitedAt = resolveQuickSwitchMarkVisitedAt(target.thread, nowIso);
    markThreadVisitedStore(target.key, targetVisitedAt);

    if (target.sourceKind === "bot" && target.conversationId !== null) {
      const conv = botSyncMaps.conversationById.get(target.conversationId);
      if (conv?.botId) {
        markBotvisBotReadOptimistic(conv.botId, targetVisitedAt);
        selectBotvisBot(conv.botId);
        selectBotvisConversation(conv.botId, conv.id);
        setBotvisWorkspaceMode("bot");
        void navigate({ to: "/$", params: { _splat: "botvis" } });
        return;
      }
    }

    void navigate({
      to: "/$environmentId/$threadId",
      params: {
        environmentId: target.environmentId,
        threadId: target.threadId,
      },
    });
  }, [
    allThreads,
    botSyncMaps.conversationById,
    currentScopedThreadKey,
    markThreadVisitedStore,
    navigate,
    props.botId,
    props.isBotMode,
    quickSwitch.nextAttention,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds Alt+] shortcut to jump directly to the next unread or pending session
  useEffect(() => {
    if (!quickSwitch.nextAttention) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        event.code === "BracketRight" &&
        !isEditableKeyboardTarget(event.target)
      ) {
        event.preventDefault();
        handleJumpNextAttention();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleJumpNextAttention, quickSwitch.nextAttention]);

  const hasQuickSwitch =
    quickSwitch.nextAttention !== null && quickSwitch.remainingAttentionCount > 0;
  const nextAttentionLabel = quickSwitch.nextAttention
    ? resolveQuickSwitchLabel(quickSwitch.nextAttention)
    : null;
  const nextAttentionIsApproval = quickSwitch.nextAttention?.tone === "pending_approval";

  const shouldRender =
    visibleStack.length > 0 ||
    taskId !== null ||
    (!props.isBotMode && hostConvId !== null) ||
    hasQuickSwitch;
  if (!shouldRender) {
    return null;
  }

  const collapsedBreadcrumbs =
    visibleStack.length > 3
      ? [
          { entry: visibleStack[0]!, index: 0 },
          null,
          { entry: visibleStack[visibleStack.length - 2]!, index: visibleStack.length - 2 },
          { entry: visibleStack[visibleStack.length - 1]!, index: visibleStack.length - 1 },
        ]
      : visibleStack.map((entry, index) => ({ entry, index }));

  return (
    <div
      data-botvis-session-nav-bar=""
      className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-3 py-1.5 text-xs"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
        {visibleStack.length > 0 || fallbackParent ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={handleBack}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border/70 bg-background/80 px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-accent"
                />
              }
            >
              <ArrowLeftIcon className="size-3" />
              <span>{t("Back", "返回")}</span>
            </TooltipTrigger>
            <TooltipPopup side="bottom">
              {visibleStack.length > 0
                ? t(
                    `Back to ${entryDisplayLabel(visibleStack[visibleStack.length - 1]!)}`,
                    `返回 ${entryDisplayLabel(visibleStack[visibleStack.length - 1]!)}`,
                  )
                : t("Back to source session", "返回源会话")}
            </TooltipPopup>
          </Tooltip>
        ) : null}

        {visibleStack.length > 0 ? (
          <nav
            aria-label={t("Session navigation trail", "会话返回路径")}
            className="flex min-w-0 items-center gap-1 overflow-hidden text-[11px] text-muted-foreground"
          >
            {collapsedBreadcrumbs.map((item) => {
              if (item === null) {
                return (
                  <span key="ellipsis" className="flex shrink-0 items-center gap-1">
                    <span className="px-0.5">…</span>
                    <ChevronRightIcon className="size-3 opacity-50" />
                  </span>
                );
              }
              const { entry, index } = item;
              return (
                <span key={`${entry.kind}-${index}`} className="flex min-w-0 items-center gap-1">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          onClick={() => handleJumpToAncestor(index)}
                          className="inline-flex max-w-[14rem] cursor-pointer items-center gap-1 truncate rounded px-1 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                        />
                      }
                    >
                      {entry.ownerKind === "bot" ? (
                        <BotIcon className="size-3 shrink-0 text-primary/80" />
                      ) : (
                        <FolderGit2Icon className="size-3 shrink-0 text-muted-foreground" />
                      )}
                      <span className="truncate">{entryDisplayLabel(entry)}</span>
                    </TooltipTrigger>
                    <TooltipPopup side="bottom">{entryDisplayLabel(entry)}</TooltipPopup>
                  </Tooltip>
                  <ChevronRightIcon className="size-3 shrink-0 opacity-50" />
                </span>
              );
            })}
            <span className="truncate font-medium text-foreground">
              {props.threadTitle?.trim() || ownerInfo.label}
            </span>
          </nav>
        ) : taskDetail ? (
          <span className="truncate text-[11px] text-muted-foreground">
            {t("Dispatched task session", "派发任务会话")}
          </span>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {hasQuickSwitch && nextAttentionLabel ? (
          <div
            data-botvis-quick-switch-pill=""
            className={
              nextAttentionIsApproval
                ? "inline-flex items-center overflow-hidden rounded-full border border-amber-500/40 bg-background/95 shadow-xs"
                : "inline-flex items-center overflow-hidden rounded-full border border-emerald-500/40 bg-background/95 shadow-xs"
            }
          >
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={() => openBotvisAllSessionsPage()}
                    className={
                      nextAttentionIsApproval
                        ? "inline-flex cursor-pointer items-center gap-1 border-r border-border/70 bg-amber-500/12 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-amber-700 transition-colors hover:bg-amber-500/20 dark:text-amber-300"
                        : "inline-flex cursor-pointer items-center gap-1 border-r border-border/70 bg-emerald-500/12 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-emerald-700 transition-colors hover:bg-emerald-500/20 dark:text-emerald-300"
                    }
                  />
                }
              >
                <span
                  className={
                    nextAttentionIsApproval
                      ? "size-1.5 rounded-full bg-amber-500"
                      : "size-1.5 rounded-full bg-emerald-500"
                  }
                />
                <span>
                  {quickSwitch.remainingAttentionCount > 99
                    ? "99+"
                    : String(quickSwitch.remainingAttentionCount)}
                </span>
              </TooltipTrigger>
              <TooltipPopup side="bottom">
                {t("View all active sessions", "查看全部活跃会话")}
              </TooltipPopup>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={handleJumpNextAttention}
                    className="inline-flex cursor-pointer items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-accent"
                  />
                }
              >
                <span>
                  {nextAttentionIsApproval
                    ? t("Next action", "下一条待处理")
                    : t("Next unread", "下一条未读")}
                </span>
                <span className="max-w-[7rem] truncate text-muted-foreground">
                  {nextAttentionLabel.owner}
                </span>
                <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" />
              </TooltipTrigger>
              <TooltipPopup side="bottom">
                {`${nextAttentionLabel.owner} · ${nextAttentionLabel.title} (Alt+])`}
              </TooltipPopup>
            </Tooltip>
          </div>
        ) : null}
        {taskDetail ? (
          <TaskStatusBadge status={taskDetail.task.status} task={taskDetail.task} />
        ) : null}
        <span
          data-session-owner-kind={ownerInfo.kind}
          className={
            ownerInfo.kind === "bot"
              ? "inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary"
              : "inline-flex items-center gap-1 rounded-full border border-border bg-background/90 px-2 py-0.5 text-[11px] font-medium text-foreground/85"
          }
        >
          {ownerInfo.kind === "bot" ? (
            <BotIcon className="size-3 shrink-0" />
          ) : (
            <FolderGit2Icon className="size-3 shrink-0 text-muted-foreground" />
          )}
          <span className="max-w-[12rem] truncate">
            {ownerInfo.kind === "bot"
              ? `Bot · ${ownerInfo.label}`
              : `${t("Project", "项目")} · ${ownerInfo.label}`}
          </span>
        </span>
      </div>
    </div>
  );
}
