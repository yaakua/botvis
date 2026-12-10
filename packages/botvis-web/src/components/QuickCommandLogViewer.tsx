import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  FolderGit2Icon,
  GlobeIcon,
  Loader2Icon,
  PlayIcon,
  RotateCcwIcon,
  SearchIcon,
  SparklesIcon,
  SquareIcon,
  TerminalIcon,
} from "lucide-react";
import type {
  ProjectInstance,
  QuickCommand,
  QuickCommandRun,
  QuickCommandRunStatus,
} from "@botvis/contracts";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";

import {
  bumpBotvisEventVersion,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { formatShortTimestamp } from "../sorting.ts";
import {
  buildQuickCommandAiDebugPrompt,
  countLogMatches,
  formatQuickCommandDuration,
  getAnsiSegmentClassName,
  highlightAnsiSegments,
  isClientHighRiskCommand,
  parseAnsiTextToSegments,
  stripAnsiSequences,
  type HighlightedAnsiTextSegment,
} from "./quickCommands.logic.ts";

import type { EnvironmentId } from "@t3tools/contracts";

export interface QuickCommandLogViewerProps {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly commandId: string;
  readonly initialRunId?: string | null | undefined;
  readonly initialCommand?: QuickCommand | null | undefined;
  readonly projectsById?: ReadonlyMap<string, ProjectInstance> | undefined;
  readonly onSendToAi?: ((prompt: string) => void) | undefined;
  readonly onRunUpdated?: ((run: QuickCommandRun, command?: QuickCommand) => void) | undefined;
  readonly triggeredBy?: "user" | "bot_ui" | "project_ui" | undefined;
  readonly compact?: boolean | undefined;
}

function getRunStatusBadgeMeta(
  status: QuickCommandRunStatus | null,
  exitCode: number | null,
  t: (en: string, zh: string) => string,
): {
  readonly label: string;
  readonly variant: "info" | "success" | "error" | "warning" | "secondary";
} {
  if (status === "running") {
    return { label: t("Running", "运行中"), variant: "info" };
  }
  if (status === "succeeded") {
    return { label: t("Succeeded", "已成功"), variant: "success" };
  }
  if (status === "failed") {
    return {
      label:
        exitCode !== null
          ? t(`Failed (exit ${exitCode})`, `失败 (退出码 ${exitCode})`)
          : t("Failed", "失败"),
      variant: "error",
    };
  }
  if (status === "stopped") {
    return { label: t("Stopped", "已停止"), variant: "warning" };
  }
  return { label: t("Ready", "未运行"), variant: "secondary" };
}

const LATEST_RUN_SENTINEL = "__latest__";

interface StreamedRunViewState {
  readonly runId: string | null;
  readonly run: QuickCommandRun | null;
  readonly text: string;
  readonly truncated: boolean;
  readonly streamError: string | null;
}

const EMPTY_STREAM_STATE: StreamedRunViewState = {
  runId: null,
  run: null,
  text: "",
  truncated: false,
  streamError: null,
};

function QuickCommandLogViewerInner({
  environmentId,
  commandId,
  initialRunId = null,
  initialCommand = null,
  projectsById,
  onSendToAi,
  onRunUpdated,
  triggeredBy = "bot_ui",
  compact = false,
}: QuickCommandLogViewerProps) {
  const api = useBotvisApi(environmentId);
  const t = useBotvisText();
  const locale = useBotvisLocale();

  const [fetchedCommand, setFetchedCommand] = useState<QuickCommand | null>(null);
  const [runs, setRuns] = useState<QuickCommandRun[]>([]);
  const [runSelection, setRunSelection] = useState<string>(() =>
    initialRunId ? initialRunId : LATEST_RUN_SENTINEL,
  );
  const [streamState, setStreamState] = useState<StreamedRunViewState>(EMPTY_STREAM_STATE);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [actionBusy, setActionBusy] = useState<"run" | "stop" | null>(null);
  const [confirmRunOpen, setConfirmRunOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [autoFollow, setAutoFollow] = useState(true);
  const [copied, setCopied] = useState(false);
  const [liveTick, setLiveTick] = useState<{
    readonly runId: string;
    readonly nowMs: number;
  } | null>(null);

  const logScrollRef = useRef<HTMLPreElement | null>(null);
  const snapshotNextOffsetRef = useRef(0);
  const snapshotTruncatedRef = useRef(false);
  const hasSnapshotRef = useRef(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onRunUpdatedRef = useRef(onRunUpdated);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest callback ref synced without re-subscribing active SSE stream
  useEffect(() => {
    onRunUpdatedRef.current = onRunUpdated;
  }, [onRunUpdated]);

  const command =
    fetchedCommand?.id === commandId
      ? fetchedCommand
      : initialCommand?.id === commandId
        ? initialCommand
        : null;

  const loadMetadata = useCallback(async () => {
    setLoadingRuns(true);
    try {
      const [runsList, listRes] = await Promise.all([
        api.listQuickCommandRuns(commandId, 20).catch(() => null),
        api.listQuickCommands().catch(() => null),
      ]);
      if (runsList !== null) {
        setRuns(runsList);
      }
      if (listRes !== null) {
        const matched = listRes.commands.find((c) => c.id === commandId);
        if (matched) setFetchedCommand(matched);
      }
    } catch {
      // Leave current state intact on transient refresh error.
    } finally {
      setLoadingRuns(false);
    }
  }, [api, commandId]);

  useBotvisRefreshEffect(loadMetadata);

  const latestRun = runs[0] ?? null;
  const effectiveRunId =
    runSelection === LATEST_RUN_SENTINEL ? (latestRun?.id ?? initialRunId ?? null) : runSelection;

  const selectedListRun = useMemo(
    () => (effectiveRunId ? (runs.find((r) => r.id === effectiveRunId) ?? null) : null),
    [effectiveRunId, runs],
  );

  const activeStreamState = streamState.runId === effectiveRunId ? streamState : EMPTY_STREAM_STATE;
  const activeRun = activeStreamState.run ?? selectedListRun;
  const logText = activeStreamState.text;
  const logTruncated = activeStreamState.truncated;
  const error = actionError ?? activeStreamState.streamError;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to external quick-command SSE log stream for effectiveRunId while mounted
  useEffect(() => {
    if (!effectiveRunId) {
      return;
    }

    let active = true;
    snapshotNextOffsetRef.current = 0;
    snapshotTruncatedRef.current = false;
    hasSnapshotRef.current = false;

    const sub = api.streamQuickCommandRunLogs(effectiveRunId, {
      onSnapshot: (event) => {
        if (!active) return;
        hasSnapshotRef.current = true;
        snapshotNextOffsetRef.current = event.nextOffset;
        snapshotTruncatedRef.current = event.truncated;
        setStreamState({
          runId: effectiveRunId,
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
          prev.runId === effectiveRunId
            ? { ...prev, text: prev.text + event.text }
            : {
                runId: effectiveRunId,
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
          prev.runId === effectiveRunId
            ? { ...prev, run: event.run }
            : {
                runId: effectiveRunId,
                run: event.run,
                text: "",
                truncated: false,
                streamError: null,
              },
        );
        setRuns((prev) =>
          prev.some((r) => r.id === event.run.id)
            ? prev.map((r) => (r.id === event.run.id ? event.run : r))
            : [event.run, ...prev],
        );
        onRunUpdatedRef.current?.(event.run);
        bumpBotvisEventVersion();
      },
      onError: (streamErr) => {
        if (!active) return;
        if (!hasSnapshotRef.current) {
          void api
            .getQuickCommandRunLogs(effectiveRunId, { offset: 0, limit: 256 * 1024 })
            .then((logs) => {
              if (!active) return;
              setStreamState({
                runId: effectiveRunId,
                run: logs.run,
                text: logs.content,
                truncated: logs.truncated,
                streamError: null,
              });
            })
            .catch(() => {
              if (!active) return;
              setStreamState((prev) => ({
                ...(prev.runId === effectiveRunId ? prev : EMPTY_STREAM_STATE),
                runId: effectiveRunId,
                streamError: streamErr.message,
              }));
            });
        } else {
          setStreamState((prev) => ({
            ...(prev.runId === effectiveRunId ? prev : EMPTY_STREAM_STATE),
            runId: effectiveRunId,
            streamError: streamErr.message,
          }));
        }
      },
    });

    return () => {
      active = false;
      sub.close();
    };
  }, [api, effectiveRunId]);

  const runningId = activeRun?.status === "running" ? activeRun.id : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives 1s elapsed duration timer while command run is active
  useEffect(() => {
    if (!runningId) return;
    const tick = () => setLiveTick({ runId: runningId, nowMs: Date.now() });
    queueMicrotask(tick);
    const timer = setInterval(tick, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [runningId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps DOM scrollTop pinned to bottom when auto-follow is enabled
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

  const commandTitle = command?.name ?? activeRun?.commandName ?? commandId;
  const commandText = activeRun?.commandSnapshot ?? command?.command ?? "";
  const cwdText = activeRun?.cwd ?? command?.cwd ?? ".";
  const scope = command?.scope ?? activeRun?.scope ?? "project";
  const projectId = command?.projectId ?? activeRun?.projectId ?? null;
  const matchedProject = projectId ? (projectsById?.get(projectId) ?? null) : null;
  const scopeLabel =
    scope === "bot"
      ? t("Bot Global", "Bot 全局")
      : (matchedProject?.name ?? projectId ?? t("Project", "项目"));

  const statusMeta = getRunStatusBadgeMeta(
    activeRun?.status ?? null,
    activeRun?.exitCode ?? null,
    t,
  );

  const liveNowMs =
    liveTick && activeRun && liveTick.runId === activeRun.id ? liveTick.nowMs : null;

  const liveDurationMs = useMemo(() => {
    if (!activeRun) return null;
    if (activeRun.durationMs !== null) return activeRun.durationMs;
    if (activeRun.status === "running" && liveNowMs !== null) {
      const start = Date.parse(activeRun.startedAt);
      if (!Number.isNaN(start)) return Math.max(0, liveNowMs - start);
    }
    return null;
  }, [activeRun, liveNowMs]);

  const executeRun = async () => {
    setActionBusy("run");
    setActionError(null);
    try {
      const res = await api.runQuickCommand(commandId, { triggeredBy });
      setFetchedCommand(res.command);
      setRuns((prev) => [res.run, ...prev.filter((r) => r.id !== res.run.id)]);
      setRunSelection(LATEST_RUN_SENTINEL);
      setStreamState({
        runId: res.run.id,
        run: res.run,
        text: "",
        truncated: false,
        streamError: null,
      });
      setAutoFollow(true);
      onRunUpdated?.(res.run, res.command);
      bumpBotvisEventVersion();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t("Failed to run command", "运行命令失败"),
      );
    } finally {
      setActionBusy(null);
    }
  };

  const handleRunClick = () => {
    const needsConfirm = Boolean(command?.confirmBeforeRun) || isClientHighRiskCommand(commandText);
    if (needsConfirm) {
      setConfirmRunOpen(true);
      return;
    }
    void executeRun();
  };

  const handleStopClick = async () => {
    if (!activeRun) return;
    setActionBusy("stop");
    setActionError(null);
    try {
      const stopped = await api.stopQuickCommandRun(activeRun.id);
      setStreamState((prev) =>
        prev.runId === stopped.id
          ? { ...prev, run: stopped }
          : {
              runId: stopped.id,
              run: stopped,
              text: logText,
              truncated: logTruncated,
              streamError: null,
            },
      );
      setRuns((prev) => prev.map((r) => (r.id === stopped.id ? stopped : r)));
      onRunUpdated?.(stopped);
      bumpBotvisEventVersion();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t("Failed to stop run", "停止命令失败"));
    } finally {
      setActionBusy(null);
    }
  };

  const handleCopyLogs = async () => {
    const plain = stripAnsiSequences(logText);
    if (!plain) return;
    try {
      await navigator.clipboard.writeText(plain);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard write unavailable.
    }
  };

  const handleAskAiToDebug = () => {
    if (!onSendToAi) return;
    const prompt = buildQuickCommandAiDebugPrompt({
      command,
      run: activeRun,
      projectName: matchedProject?.name ?? (scope === "bot" ? null : projectId),
      logText,
      locale,
    });
    onSendToAi(prompt);
  };

  const isRunning = activeRun?.status === "running";
  const isFailed = activeRun?.status === "failed";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 text-xs" data-botvis-quick-command-logs="">
      {/* Command Header & Metadata */}
      <div className="shrink-0 space-y-2 rounded-lg border border-border/80 bg-card p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <TerminalIcon className="size-3.5 shrink-0 text-primary" />
            <span className="truncate text-[13px] font-semibold text-foreground">
              {commandTitle}
            </span>
            <Badge variant="secondary" size="sm">
              {scope === "bot" ? (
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
            {activeRun ? (
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {formatQuickCommandDuration(
                  liveDurationMs,
                  activeRun.startedAt,
                  activeRun.finishedAt,
                )}
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {isRunning ? (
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
            ) : (
              <Button
                type="button"
                size="xs"
                variant={activeRun ? "outline" : "default"}
                disabled={actionBusy !== null}
                onClick={handleRunClick}
              >
                {activeRun ? <RotateCcwIcon className="size-3" /> : <PlayIcon className="size-3" />}
                {activeRun ? t("Re-run", "重新运行") : t("Run", "运行")}
              </Button>
            )}

            {onSendToAi ? (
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

        {commandText ? (
          <div className="space-y-1">
            <code className="block truncate rounded bg-muted/60 px-2 py-1 font-mono text-[11px] text-foreground">
              $ {commandText}
            </code>
            <div className="truncate font-mono text-[10.5px] text-muted-foreground">
              cwd: {cwdText}
            </div>
          </div>
        ) : null}
      </div>

      {/* Controls Bar: Run history, search, auto-follow, copy */}
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {runs.length > 0 ? (
          <div className={compact ? "min-w-36 flex-1" : "w-56"}>
            <Select
              value={runSelection}
              disabled={loadingRuns && runs.length === 0}
              onValueChange={(value) => {
                if (value) setRunSelection(value);
              }}
            >
              <SelectTrigger size="compact" aria-label={t("Select run history", "选择历史运行")}>
                <SelectValue>
                  {runSelection === LATEST_RUN_SENTINEL && latestRun
                    ? `#latest (${getRunStatusBadgeMeta(latestRun.status, latestRun.exitCode, t).label})`
                    : activeRun
                      ? `${formatShortTimestamp(activeRun.startedAt)} · ${statusMeta.label}`
                      : t("Latest run", "最近运行")}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {latestRun ? (
                  <SelectItem value={LATEST_RUN_SENTINEL}>
                    #latest · {getRunStatusBadgeMeta(latestRun.status, latestRun.exitCode, t).label}
                  </SelectItem>
                ) : null}
                {runs.map((run, idx) => {
                  const meta = getRunStatusBadgeMeta(run.status, run.exitCode, t);
                  const dur = formatQuickCommandDuration(
                    run.durationMs,
                    run.startedAt,
                    run.finishedAt,
                  );
                  return (
                    <SelectItem key={run.id} value={run.id}>
                      #{runs.length - idx} · {meta.label} · {formatShortTimestamp(run.startedAt)} (
                      {dur})
                    </SelectItem>
                  );
                })}
              </SelectPopup>
            </Select>
          </div>
        ) : null}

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

      {/* Log Output Surface */}
      {!effectiveRunId ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border/80 px-4 py-10 text-center text-muted-foreground">
          <TerminalIcon className="size-5 opacity-60" />
          <div className="text-xs">
            {t("No runs recorded for this command yet.", "该命令暂无执行记录。")}
          </div>
          <Button type="button" size="xs" variant="default" onClick={handleRunClick}>
            <PlayIcon className="size-3" />
            {t("Run Command", "立即运行")}
          </Button>
        </div>
      ) : (
        <pre
          ref={logScrollRef}
          onScroll={handleLogScroll}
          className="min-h-48 flex-1 overflow-auto rounded-lg border border-border bg-zinc-950 p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-words text-zinc-100"
        >
          {renderedSegments.length === 0 ? (
            <span className="text-zinc-500">
              {isRunning
                ? t("Waiting for command output...", "正在等待命令输出...")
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
      )}

      <AlertDialog open={confirmRunOpen} onOpenChange={setConfirmRunOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <span className="inline-flex items-center gap-2">
                <AlertTriangleIcon className="size-4 text-warning-foreground" />
                {t("Confirm Command Execution", "确认执行快捷命令")}
              </span>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {isClientHighRiskCommand(commandText)
                ? t(
                    "This command matches a high-risk pattern. Review the command and working directory before running.",
                    "该命令包含高风险操作模式，请在运行前仔细核对命令与工作目录。",
                  )
                : t(
                    "This command requires confirmation before running.",
                    "该命令设置了运行前确认，请核对后继续。",
                  )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5 px-6 pb-4 text-xs">
            <code className="block rounded border border-border bg-muted px-2.5 py-1.5 font-mono text-[11px] text-foreground">
              {commandText}
            </code>
            <div className="font-mono text-[11px] text-muted-foreground">cwd: {cwdText}</div>
          </div>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" size="sm" />}>
              {t("Cancel", "取消")}
            </AlertDialogClose>
            <Button
              type="button"
              variant={isClientHighRiskCommand(commandText) ? "destructive" : "default"}
              size="sm"
              onClick={() => {
                setConfirmRunOpen(false);
                void executeRun();
              }}
            >
              {t("Run Command", "确认执行")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

export function QuickCommandLogViewer(props: QuickCommandLogViewerProps) {
  return (
    <QuickCommandLogViewerInner key={`${props.commandId}:${props.initialRunId ?? ""}`} {...props} />
  );
}
