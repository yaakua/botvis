import { ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, BotIcon, ChevronRightIcon, FolderGit2Icon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import type { ExperimentalWebChatTopBannerProps } from "~/product/WebFeature";
import {
  makeBotSessionNavKey,
  makeThreadSessionNavKey,
  popSessionNavTo,
  trimSessionNavForCurrent,
  useSessionNavStack,
  type SessionNavEntry,
} from "~/state/sessionNavStack";

import type { TaskDetailResponse } from "../api.ts";
import {
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisWorkspaceMode,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import {
  extractConversationIdFromHostThreadId,
  extractTaskIdFromHostThreadId,
} from "../scheduledTasksAdapter.ts";
import { useBotvisSharedSnapshot } from "./BotvisThreadIntegration.tsx";
import { TaskStatusBadge } from "./StatusBadges.tsx";

function entryDisplayLabel(entry: SessionNavEntry): string {
  const title = entry.title.trim();
  const owner = entry.ownerLabel.trim();
  if (owner && title && owner !== title) {
    return `${owner} · ${title}`;
  }
  return title || owner || (entry.kind === "bot" ? "Bot" : "Thread");
}

export function BotvisSessionNavBar(props: ExperimentalWebChatTopBannerProps) {
  const navigate = useNavigate();
  const t = useBotvisText();
  const api = useBotvisApi(props.environmentId);
  const snapshot = useBotvisSharedSnapshot(props.environmentId);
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
    readonly botName: string | null;
  } | null>(null);

  const taskDetail = taskId && taskDetailState?.taskId === taskId ? taskDetailState.detail : null;
  const resolvedConvBotName =
    !props.isBotMode && hostConvId && resolvedConvBotState?.threadId === rawThreadId
      ? resolvedConvBotState.botName
      : null;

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
      .getThreadContext(rawThreadId)
      .then((ctx) => {
        if (cancelled) return;
        setResolvedConvBotState({ threadId: rawThreadId, botName: ctx.bot?.name ?? null });
      })
      .catch(() => {
        if (!cancelled) {
          setResolvedConvBotState({ threadId: rawThreadId, botName: null });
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

  const shouldRender =
    visibleStack.length > 0 || taskId !== null || (!props.isBotMode && hostConvId !== null);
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
        {taskDetail ? <TaskStatusBadge status={taskDetail.task.status} /> : null}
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
