import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookmarkPlusIcon,
  CheckIcon,
  CopyIcon,
  FolderGit2Icon,
  GlobeIcon,
  Loader2Icon,
  RotateCcwIcon,
  SearchIcon,
  SparklesIcon,
  SquareIcon,
  TerminalIcon,
} from "lucide-react";
import type {
  ProjectInstance,
  SessionBackgroundRun,
  SessionBackgroundTriggeredBy,
} from "@botvis/contracts";
import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts";

import {
  CommandOutputPanel,
  useCommandOutputStreaming,
} from "~/components/chat/CommandOutputPanel";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useStableCallback } from "~/hooks/useStableCallback";
import { tickTextContent } from "~/lib/tickTextContent";

import { bumpBotvisEventVersion, useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import {
  buildQuickCommandAiDebugPrompt,
  countLogMatches,
  formatQuickCommandDuration,
  getAnsiSegmentClassName,
  highlightAnsiSegments,
  parseAnsiTextToSegments,
  stripAnsiSequences,
  type HighlightedAnsiTextSegment,
} from "./quickCommands.logic.ts";
import {
  formatSessionBackgroundElapsed,
  managedRunToSessionBackgroundTask,
  type SessionBackgroundTaskItem,
} from "./sessionBackgroundTasks.logic.ts";

export interface SessionBackgroundLogViewerProps {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly task: SessionBackgroundTaskItem;
  readonly projectsById?: ReadonlyMap<string, ProjectInstance> | undefined;
  readonly triggeredBy?: SessionBackgroundTriggeredBy | undefined;
  readonly compact?: boolean | undefined;
  readonly onStop?: ((task: SessionBackgroundTaskItem) => Promise<void>) | undefined;
  readonly onRestart?:
    | ((task: SessionBackgroundTaskItem) => Promise<SessionBackgroundTaskItem | null>)
    | undefined;
  readonly onSendToAi?: ((prompt: string) => void) | undefined;
  readonly onSaveAsQuickCommand?: ((task: SessionBackgroundTaskItem) => void) | undefined;
  readonly onBackgroundChanged?: (() => void | Promise<void>) | undefined;
}

interface ManagedStreamState {
  readonly runId: string | null;
  readonly run: SessionBackgroundRun | null;
  readonly text: string;
  readonly truncated: boolean;
  readonly streamError: string | null;
}

const EMPTY_MANAGED_STREAM: ManagedStreamState = {
  runId: null,
  run: null,
  text: "",
  truncated: false,
  streamError: null,
};

function ProviderOutputSurface({
  environmentId,
  threadId,
  itemId,
  command,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId | null;
  readonly command: string | null;
}) {
  const t = useBotvisText();
  const streamsOutput = useCommandOutputStreaming(environmentId);

  if (itemId && streamsOutput) {
    return (
      <div className="min-h-48 flex-1 overflow-auto rounded-lg border border-border bg-zinc-950 p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-words text-zinc-100">
        <CommandOutputPanel environmentId={environmentId} threadId={threadId} itemId={itemId} />
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border/80 px-4 py-8 text-center text-muted-foreground">
      <TerminalIcon className="size-5 opacity-60" />
      <div className="text-xs">
        {t(
          "This session background task does not expose streamable command output.",
          "该会话后台任务未提供可流式订阅的控制台输出。",
        )}
      </div>
      {command ? (
        <code className="max-w-full truncate rounded bg-muted px-2 py-1 font-mono text-[11px] text-foreground">
          $ {command}
        </code>
      ) : null}
    </div>
  );
}

function SessionBackgroundLogViewerInner({
  environmentId,
  task,
  projectsById,
  triggeredBy = "user",
  compact = false,
  onStop,
  onRestart,
  onSendToAi,
  onSaveAsQuickCommand,
  onBackgroundChanged,
}: SessionBackgroundLogViewerProps) {
  const api = useBotvisApi(environmentId);
  const locale = useBotvisLocale();
  const t = useBotvisText();

  const [activeTask, setActiveTask] = useState<SessionBackgroundTaskItem>(task);
  const [streamState, setStreamState] = useState<ManagedStreamState>(() =>
    task.kind === "managed"
      ? {
          runId: task.runId,
          run: task.run,
          text: "",
          truncated: false,
          streamError: null,
        }
      : EMPTY_MANAGED_STREAM,
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [autoFollow, setAutoFollow] = useState(true);
  const [copied, setCopied] = useState(false);
  const [actionBusy, setActionBusy] = useState<"stop" | "restart" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const logScrollRef = useRef<HTMLPreElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const snapshotNextOffsetRef = useRef(0);
  const snapshotTruncatedRef = useRef(false);
  const hasSnapshotRef = useRef(false);
  const notifyBackgroundChanged = useStableCallback(() => {
    void onBackgroundChanged?.();
  });

  const managedRunId = activeTask.kind === "managed" ? activeTask.runId : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to external SSE log stream for managed background runs
  useEffect(() => {
    if (!managedRunId) return;
    let active = true;
    hasSnapshotRef.current = false;
    snapshotNextOffsetRef.current = 0;
    snapshotTruncatedRef.current = false;

    const sub = api.subscribeBackgroundRunStream(managedRunId, {
      onSnapshot: (event) => {
        if (!active) return;
        hasSnapshotRef.current = true;
        snapshotNextOffsetRef.current = event.nextOffset;
        snapshotTruncatedRef.current = event.truncated;
        setStreamState({
          runId: managedRunId,
          run: event.run,
          text: event.content,
          truncated: event.truncated,
          streamError: null,
        });
      },
      onChunk: (event) => {
        if (!active) return;
        if (
          !snapshotTruncatedRef.current &&
          event.offset > 0 &&
          event.offset <= snapshotNextOffsetRef.current
        ) {
          return;
        }
        setStreamState((prev) =>
          prev.runId === managedRunId
            ? { ...prev, text: prev.text + event.text }
            : {
                runId: managedRunId,
                run: null,
                text: event.text,
                truncated: false,
                streamError: null,
              },
        );
      },
      onExit: (event) => {
        if (!active) return;
        setStreamState((prev) =>
          prev.runId === managedRunId
            ? { ...prev, run: event.run }
            : {
                runId: managedRunId,
                run: event.run,
                text: "",
                truncated: false,
                streamError: null,
              },
        );
        bumpBotvisEventVersion();
        notifyBackgroundChanged();
      },
      onError: (streamErr) => {
        if (!active) return;
        if (!hasSnapshotRef.current) {
          void api
            .getBackgroundRunLogs(managedRunId, { offset: 0, limit: 256 * 1024 })
            .then((logs) => {
              if (!active) return;
              setStreamState({
                runId: managedRunId,
                run: logs.run,
                text: logs.content,
                truncated: logs.truncated,
                streamError: null,
              });
            })
            .catch(() => {
              if (!active) return;
              setStreamState((prev) => ({
                ...(prev.runId === managedRunId ? prev : EMPTY_MANAGED_STREAM),
                runId: managedRunId,
                streamError: streamErr.message,
              }));
            });
        } else {
          setStreamState((prev) => ({
            ...(prev.runId === managedRunId ? prev : EMPTY_MANAGED_STREAM),
            runId: managedRunId,
            streamError: streamErr.message,
          }));
        }
      },
    });

    return () => {
      active = false;
      sub.close();
    };
  }, [api, managedRunId, notifyBackgroundChanged]);

  const activeRun =
    activeTask.kind === "managed"
      ? streamState.runId === activeTask.runId && streamState.run
        ? streamState.run
        : activeTask.run
      : null;
  const logText =
    activeTask.kind === "managed" && streamState.runId === activeTask.runId ? streamState.text : "";
  const logTruncated =
    activeTask.kind === "managed" &&
    streamState.runId === activeTask.runId &&
    streamState.truncated;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pins DOM scrollTop to bottom while auto-follow is active
  useEffect(() => {
    if (!autoFollow) return;
    const el = logScrollRef.current;
    if (!el || logText.length === 0) return;
    el.scrollTop = el.scrollHeight;
  }, [autoFollow, logText]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears clipboard confirmation timer on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleLogScroll = () => {
    const el = logScrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
    if (!nearBottom && autoFollow) {
      setAutoFollow(false);
    } else if (nearBottom && !autoFollow) {
      setAutoFollow(true);
    }
  };

  const renderedSegments = useMemo(() => {
    const parsed = parseAnsiTextToSegments(logText);
    const highlighted = highlightAnsiSegments(parsed, searchQuery);
    const items: Array<{
      readonly segKey: string;
      readonly segment: HighlightedAnsiTextSegment;
    }> = [];
    let offset = 0;
    for (const segment of highlighted) {
      items.push({
        segKey: `${offset}:${segment.text.length}:${segment.highlight ? 1 : 0}`,
        segment,
      });
      offset += segment.text.length;
    }
    return items;
  }, [logText, searchQuery]);

  const matchCount = useMemo(
    () => (searchQuery.trim() ? countLogMatches(logText, searchQuery) : 0),
    [logText, searchQuery],
  );

  const isRunning = activeTask.kind === "provider" || activeRun?.status === "running";
  const isFailed = activeRun?.status === "failed";
  const matchedProject =
    activeTask.projectId && projectsById ? (projectsById.get(activeTask.projectId) ?? null) : null;
  const scopeLabel =
    activeTask.kind === "managed" && activeTask.scope === "bot"
      ? t("Bot Global", "Bot 全局")
      : (matchedProject?.name ??
        (activeTask.kind === "provider" ? activeTask.projectName : null) ??
        activeTask.projectId ??
        t("Project", "项目"));

  const statusMeta: {
    readonly label: string;
    readonly variant: "info" | "success" | "error" | "warning";
  } = isRunning
    ? { label: t("Running", "运行中"), variant: "info" }
    : activeRun?.status === "succeeded"
      ? { label: t("Succeeded (removed from panel)", "已成功（已从面板移除）"), variant: "success" }
      : activeRun?.status === "failed"
        ? {
            label:
              activeRun.exitCode !== null
                ? t(
                    `Failed exit ${activeRun.exitCode} (removed from panel)`,
                    `失败 退出码 ${activeRun.exitCode}（已从面板移除）`,
                  )
                : t("Failed (removed from panel)", "失败（已从面板移除）"),
            variant: "error",
          }
        : {
            label: t("Stopped (removed from panel)", "已停止（已从面板移除）"),
            variant: "warning",
          };

  const handleStopClick = async () => {
    if (!isRunning || actionBusy !== null) return;
    setActionBusy("stop");
    setActionError(null);
    try {
      if (onStop) {
        await onStop(activeTask);
      } else if (activeTask.kind === "managed") {
        const stopped = await api.stopBackgroundRun(activeTask.runId);
        setStreamState((prev) => ({
          ...prev,
          runId: stopped.id,
          run: stopped,
        }));
      }
      bumpBotvisEventVersion();
      await onBackgroundChanged?.();
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : t("Failed to stop background task", "停止后台任务失败"),
      );
    } finally {
      setActionBusy(null);
    }
  };

  const handleRestartClick = async () => {
    if (actionBusy !== null) return;
    setActionBusy("restart");
    setActionError(null);
    try {
      let nextTask: SessionBackgroundTaskItem | null = null;
      if (onRestart) {
        nextTask = await onRestart(activeTask);
      } else if (activeTask.kind === "managed") {
        const restarted = await api.restartBackgroundRun(activeTask.runId, triggeredBy);
        nextTask = managedRunToSessionBackgroundTask(restarted);
      }
      if (nextTask) {
        setActiveTask(nextTask);
        if (nextTask.kind === "managed") {
          setStreamState({
            runId: nextTask.runId,
            run: nextTask.run,
            text: "",
            truncated: false,
            streamError: null,
          });
        }
      }
      bumpBotvisEventVersion();
      await onBackgroundChanged?.();
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : t("Failed to restart background task", "重启后台任务失败"),
      );
    } finally {
      setActionBusy(null);
    }
  };

  const handleCopyLogs = async () => {
    if (!logText || typeof navigator === "undefined" || !navigator.clipboard) return;
    await navigator.clipboard.writeText(stripAnsiSequences(logText));
    setCopied(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopied(false), 1800);
  };

  const handleAskAiToDebug = () => {
    if (!onSendToAi || !activeTask.command) return;
    const prompt = buildQuickCommandAiDebugPrompt({
      run: {
        commandName: activeTask.label,
        commandSnapshot: activeTask.command,
        cwd: activeTask.cwd ?? ".",
        scope:
          activeTask.kind === "managed"
            ? activeTask.scope
            : activeTask.projectId
              ? "project"
              : "bot",
        status: activeRun?.status ?? "running",
        exitCode: activeRun?.exitCode ?? null,
      },
      projectName: scopeLabel,
      logText: stripAnsiSequences(logText),
      locale,
    });
    onSendToAi(prompt);
  };

  const error = actionError ?? (activeTask.kind === "managed" ? streamState.streamError : null);
  const canRestart = Boolean(onRestart || activeTask.kind === "managed");

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5">
      <div className="shrink-0 space-y-2 rounded-lg border border-border/80 bg-card p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {activeTask.kind === "provider" ? (
              <SparklesIcon className="size-3.5 shrink-0 text-primary" />
            ) : (
              <TerminalIcon className="size-3.5 shrink-0 text-primary" />
            )}
            <span className="truncate text-[13px] font-semibold text-foreground">
              {activeTask.label}
            </span>
            <Badge variant="outline" size="sm">
              {activeTask.kind === "provider"
                ? t("Session Temp", "会话临时")
                : t("Background Task", "临时后台任务")}
            </Badge>
            <Badge variant="secondary" size="sm">
              {activeTask.kind === "managed" && activeTask.scope === "bot" ? (
                <GlobeIcon className="size-2.5" />
              ) : (
                <FolderGit2Icon className="size-2.5" />
              )}
              {scopeLabel}
            </Badge>
            <Badge variant={statusMeta.variant} size="sm">
              {isRunning ? <Loader2Icon className="size-2.5 animate-spin" /> : null}
              {statusMeta.label}
            </Badge>
            {activeRun?.pid ? (
              <span className="font-mono text-[10.5px] text-muted-foreground">
                PID {activeRun.pid}
              </span>
            ) : null}
            {activeRun?.durationMs !== null && activeRun?.durationMs !== undefined ? (
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {formatQuickCommandDuration(
                  activeRun.durationMs,
                  activeRun.startedAt,
                  activeRun.finishedAt,
                )}
              </span>
            ) : activeTask.startedAt ? (
              <span
                ref={tickTextContent(
                  (nowMs) => formatSessionBackgroundElapsed(activeTask.startedAt, nowMs),
                  isRunning,
                )}
                className="font-mono text-[11px] tabular-nums text-muted-foreground"
              />
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {isRunning && (onStop || activeTask.kind === "managed") ? (
              <Button
                type="button"
                size="xs"
                variant="destructive-outline"
                disabled={actionBusy !== null}
                onClick={() => void handleStopClick()}
              >
                <SquareIcon className="size-3" />
                {t("Stop", "停止")}
              </Button>
            ) : null}

            {canRestart ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={actionBusy !== null}
                onClick={() => void handleRestartClick()}
              >
                {actionBusy === "restart" ? (
                  <Loader2Icon className="size-3 animate-spin" />
                ) : (
                  <RotateCcwIcon className="size-3" />
                )}
                {t("Restart", "重启")}
              </Button>
            ) : null}

            {onSaveAsQuickCommand && activeTask.command ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => onSaveAsQuickCommand(activeTask)}
              >
                <BookmarkPlusIcon className="size-3" />
                {t("Save Command", "存为快捷命令")}
              </Button>
            ) : null}

            {onSendToAi && activeTask.command ? (
              <Button
                type="button"
                size="xs"
                variant={isFailed ? "default" : "outline"}
                onClick={handleAskAiToDebug}
              >
                <SparklesIcon className="size-3" />
                {t("Ask AI to debug", "发给 AI 分析")}
              </Button>
            ) : null}
          </div>
        </div>

        {activeTask.command ? (
          <div className="space-y-1">
            <code className="block truncate rounded bg-muted/60 px-2 py-1 font-mono text-[11px] text-foreground">
              $ {activeTask.command}
            </code>
            {activeTask.cwd ? (
              <div className="truncate font-mono text-[10.5px] text-muted-foreground">
                cwd: {activeTask.cwd}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {activeTask.kind === "managed" ? (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <div className="relative min-w-36 flex-1">
              <Input
                size="compact"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t("Search logs...", "搜索日志...")}
              />
            </div>

            {searchQuery.trim() ? (
              <Badge variant="outline" size="sm">
                <SearchIcon className="size-2.5" />
                {t(`${matchCount} matches`, `${matchCount} 处匹配`)}
              </Badge>
            ) : null}

            <Button
              type="button"
              size="compact"
              variant={autoFollow ? "secondary" : "outline"}
              aria-pressed={autoFollow}
              onClick={() => {
                const next = !autoFollow;
                setAutoFollow(next);
                if (next && logScrollRef.current) {
                  logScrollRef.current.scrollTop = logScrollRef.current.scrollHeight;
                }
              }}
            >
              {t("Auto-follow", "自动跟随")}
            </Button>

            <Button
              type="button"
              size="compact"
              variant="outline"
              disabled={!logText}
              onClick={() => void handleCopyLogs()}
            >
              {copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
              {copied ? t("Copied", "已复制") : t("Copy", "复制")}
            </Button>
          </div>

          {error ? (
            <div className="shrink-0 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground">
              {error}
            </div>
          ) : null}

          {logTruncated ? (
            <div className="shrink-0 rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1 text-[11px] text-warning-foreground">
              {t(
                "Output exceeded limit; showing latest log tail.",
                "输出日志较长，当前展示最新尾部内容。",
              )}
            </div>
          ) : null}

          <pre
            ref={logScrollRef}
            onScroll={handleLogScroll}
            className={`${compact ? "min-h-40" : "min-h-48"} flex-1 overflow-auto rounded-lg border border-border bg-zinc-950 p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-words text-zinc-100`}
          >
            {renderedSegments.length === 0 ? (
              <span className="text-zinc-500">
                {isRunning
                  ? t("Waiting for background task output...", "正在等待后台任务输出...")
                  : t("(No output)", "（无输出内容）")}
              </span>
            ) : (
              renderedSegments.map(({ segKey, segment }) => {
                const cls = getAnsiSegmentClassName(segment);
                if (segment.highlight) {
                  return (
                    <mark
                      key={segKey}
                      className={`rounded-xs bg-amber-400/35 px-0.5 text-amber-100 ${cls ?? ""}`}
                    >
                      {segment.text}
                    </mark>
                  );
                }
                return (
                  <span key={segKey} className={cls}>
                    {segment.text}
                  </span>
                );
              })
            )}
          </pre>
        </>
      ) : (
        <>
          {error ? (
            <div className="shrink-0 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground">
              {error}
            </div>
          ) : null}
          <ProviderOutputSurface
            environmentId={activeTask.environmentId}
            threadId={activeTask.sourceThreadId}
            itemId={activeTask.itemId}
            command={activeTask.command}
          />
        </>
      )}
    </div>
  );
}

export function SessionBackgroundLogViewer(props: SessionBackgroundLogViewerProps) {
  return <SessionBackgroundLogViewerInner key={props.task.id} {...props} />;
}
