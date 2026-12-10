import { useState } from "react";
import {
  AlertCircleIcon,
  BotIcon,
  ChevronRightIcon,
  FileEditIcon,
  GlobeIcon,
  InfoIcon,
  ListTodoIcon,
  Loader2Icon,
  SearchIcon,
  SparklesIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";

import { AnimatedDisclosure, AnimatedNumber } from "~/components/ui/motion";
import { tickTextContent } from "~/lib/tickTextContent";
import {
  computeProcessStats,
  deriveElapsedMs,
  formatActionStatsText,
  formatProcessDuration,
  groupProcessSteps,
  summarizeProcessSteps,
  type BotChatProcessDisplayItem,
  type BotChatProcessStepType,
  type BotChatProcessStepView,
  type BotChatProcessView,
} from "./BotChatProcessPanel.logic.ts";

const MAX_LIVE_VISIBLE_ITEMS = 3;

function DiffStats({
  additions,
  deletions,
}: {
  readonly additions: number;
  readonly deletions: number;
}) {
  if (additions <= 0 && deletions <= 0) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums">
      {additions > 0 ? (
        <span className="text-emerald-600 dark:text-emerald-400">
          <AnimatedNumber value={additions} prefix="+" />
        </span>
      ) : null}
      {deletions > 0 ? (
        <span className="text-rose-600 dark:text-rose-400">
          <AnimatedNumber value={deletions} prefix="-" />
        </span>
      ) : null}
    </span>
  );
}

function ProcessDurationText({
  startedAt,
  completedAt,
  durationMs,
  live,
  className = "shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground/80",
}: {
  readonly startedAt?: string | undefined;
  readonly completedAt?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly live: boolean;
  readonly className?: string;
}) {
  if (deriveElapsedMs({ startedAt, completedAt, durationMs, live }, 0) === null) {
    return null;
  }

  return (
    <span
      ref={tickTextContent((nowMs) => {
        const elapsed = deriveElapsedMs({ startedAt, completedAt, durationMs, live }, nowMs);
        return elapsed === null ? "" : formatProcessDuration(elapsed);
      }, live)}
      className={className}
    />
  );
}

function StepIcon({
  type,
  isRunning,
  isFailed,
}: {
  readonly type: BotChatProcessStepType;
  readonly isRunning: boolean;
  readonly isFailed: boolean;
}) {
  if (isFailed || type === "error") {
    return <AlertCircleIcon className="size-3.5 shrink-0 text-destructive" />;
  }
  if (isRunning) {
    return <Loader2Icon className="size-3.5 shrink-0 animate-spin text-primary/80" />;
  }
  switch (type) {
    case "reasoning":
      return <SparklesIcon className="size-3.5 shrink-0 text-blue-500 dark:text-blue-400" />;
    case "command":
      return <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />;
    case "file_change":
      return <FileEditIcon className="size-3.5 shrink-0 text-muted-foreground" />;
    case "file_search":
      return <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />;
    case "web_search":
      return <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" />;
    case "subagent":
      return <BotIcon className="size-3.5 shrink-0 text-muted-foreground" />;
    case "plan":
      return <ListTodoIcon className="size-3.5 shrink-0 text-muted-foreground" />;
    case "notice":
      return <InfoIcon className="size-3.5 shrink-0 text-muted-foreground" />;
    case "tool":
    default:
      return <WrenchIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  }
}

function fallbackStepTitle(type: BotChatProcessStepType, isChinese: boolean): string {
  switch (type) {
    case "reasoning":
      return isChinese ? "正在思考..." : "Thinking...";
    case "command":
      return isChinese ? "执行命令" : "Running command";
    case "file_change":
      return isChinese ? "修改文件" : "Editing file";
    case "file_search":
      return isChinese ? "搜索文件" : "Searching files";
    case "web_search":
      return isChinese ? "搜索网页" : "Searching web";
    case "subagent":
      return isChinese ? "子任务执行" : "Subagent";
    case "plan":
      return isChinese ? "制定计划" : "Planning";
    case "notice":
      return isChinese ? "提示" : "Notice";
    case "error":
      return isChinese ? "执行出错" : "Error";
    case "tool":
    default:
      return isChinese ? "调用工具" : "Tool call";
  }
}

function ProcessStepRow({
  step,
  turnLive,
  isChinese,
}: {
  readonly step: BotChatProcessStepView;
  readonly turnLive: boolean;
  readonly isChinese: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const isStepRunning = turnLive && (step.status === "running" || step.status === "pending");
  const isStepFailed = step.status === "failed";
  const hasDetail = Boolean(step.detail && step.detail.trim().length > 0);
  const label = step.title.trim() || fallbackStepTitle(step.type, isChinese);
  const isCodeLike = step.type === "command" || step.type === "file_change" || step.type === "tool";

  return (
    <div className="min-w-0">
      <button
        type="button"
        disabled={!hasDetail}
        onClick={() => {
          if (hasDetail) setExpanded((prev) => !prev);
        }}
        className={`group flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12.5px] leading-snug transition-colors ${
          hasDetail ? "cursor-pointer hover:bg-accent/50" : "cursor-default"
        }`}
      >
        <StepIcon type={step.type} isRunning={isStepRunning} isFailed={isStepFailed} />
        <span
          className={`min-w-0 truncate ${
            isStepFailed
              ? "text-destructive"
              : isStepRunning
                ? "text-foreground"
                : "text-foreground/80"
          } ${isCodeLike ? "font-mono text-[12px]" : ""}`}
        >
          {label}
        </span>
        <DiffStats additions={step.additions ?? 0} deletions={step.deletions ?? 0} />
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          <ProcessDurationText
            startedAt={step.startedAt}
            completedAt={step.completedAt}
            durationMs={step.durationMs}
            live={isStepRunning}
          />
          {hasDetail ? (
            <ChevronRightIcon
              className={`size-3.5 text-muted-foreground/70 transition-transform duration-240 ease-(--ease-spring-snappy) motion-reduce:transition-none group-hover:text-foreground ${
                expanded ? "rotate-90" : ""
              }`}
            />
          ) : null}
        </span>
      </button>

      {hasDetail ? (
        <AnimatedDisclosure open={expanded}>
          <div className="mt-1 mb-1.5 ml-5 rounded-lg border border-border/60 bg-muted/35 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
            <pre
              className={`max-h-72 overflow-auto whitespace-pre-wrap break-words ${
                isCodeLike ? "font-mono text-[11.5px]" : "font-sans"
              }`}
            >
              {step.detail}
            </pre>
          </div>
        </AnimatedDisclosure>
      ) : null}
    </div>
  );
}

function ProcessActionGroupRow({
  group,
  turnLive,
  isChinese,
}: {
  readonly group: Extract<BotChatProcessDisplayItem, { kind: "action_group" }>;
  readonly turnLive: boolean;
  readonly isChinese: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const isGroupRunning = turnLive && group.isRunning;
  const label =
    formatActionStatsText(group.stats, isChinese) ||
    (isChinese ? `执行了 ${group.steps.length} 个操作` : `Ran ${group.steps.length} actions`);

  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="group flex w-full cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12.5px] leading-snug transition-colors hover:bg-accent/50"
      >
        <StepIcon type={group.primaryType} isRunning={isGroupRunning} isFailed={group.isFailed} />
        <span
          className={`min-w-0 truncate ${
            group.isFailed
              ? "text-destructive"
              : isGroupRunning
                ? "text-foreground"
                : "text-foreground/80"
          }`}
        >
          {label}
        </span>
        <DiffStats additions={group.stats.additions} deletions={group.stats.deletions} />
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          <ProcessDurationText
            startedAt={group.startedAt}
            completedAt={group.completedAt}
            durationMs={group.durationMs}
            live={isGroupRunning}
          />
          <ChevronRightIcon
            className={`size-3.5 text-muted-foreground/70 transition-transform duration-240 ease-(--ease-spring-snappy) motion-reduce:transition-none group-hover:text-foreground ${
              expanded ? "rotate-90" : ""
            }`}
          />
        </span>
      </button>

      <AnimatedDisclosure open={expanded}>
        <div className="mt-0.5 mb-1 ml-4 space-y-0.5 border-l border-border/60 pl-2">
          {group.steps.map((step) => (
            <ProcessStepRow key={step.id} step={step} turnLive={turnLive} isChinese={isChinese} />
          ))}
        </div>
      </AnimatedDisclosure>
    </div>
  );
}

export interface BotChatProcessPanelProps {
  readonly process: BotChatProcessView | null;
  readonly isPendingOrStreaming: boolean;
  readonly fallbackStartedAt?: string | undefined;
  readonly waitingLabel: string;
  readonly isChinese: boolean;
}

export function BotChatProcessPanel({
  process,
  isPendingOrStreaming,
  fallbackStartedAt,
  waitingLabel,
  isChinese,
}: BotChatProcessPanelProps) {
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const steps = process?.steps ?? [];
  const startedAt = process?.startedAt ?? fallbackStartedAt;
  const completedAt = process?.completedAt;
  const durationMs = process?.durationMs;

  if (steps.length === 0) {
    if (!isPendingOrStreaming) return null;
    return (
      <div className="mb-2 inline-flex items-center gap-2 rounded-xl border border-border/60 bg-card/60 px-3 py-2 text-xs text-muted-foreground">
        <Loader2Icon className="size-3.5 animate-spin text-muted-foreground" />
        <span>{waitingLabel}</span>
        {startedAt ? (
          <>
            <span className="text-muted-foreground/50">·</span>
            <ProcessDurationText
              startedAt={startedAt}
              completedAt={completedAt}
              durationMs={durationMs}
              live={true}
            />
          </>
        ) : null}
      </div>
    );
  }

  const totalStats = computeProcessStats(steps);
  const groupedItems = groupProcessSteps(steps);
  const summaryLabel = summarizeProcessSteps(steps, isChinese);

  // Completed turns collapse to the single Mira-style summary line unless the user expands them.
  // Running turns show the latest few grouped items inline, with the summary header toggling full history.
  const showAll = userExpanded ?? false;
  const visibleItems = isPendingOrStreaming
    ? showAll
      ? groupedItems
      : groupedItems.slice(-MAX_LIVE_VISIBLE_ITEMS)
    : showAll
      ? groupedItems
      : [];
  const hiddenCount = isPendingOrStreaming
    ? Math.max(0, groupedItems.length - visibleItems.length)
    : 0;
  const isHeaderExpanded = showAll || (isPendingOrStreaming && hiddenCount === 0);

  return (
    <div className="mb-2 space-y-1">
      <button
        type="button"
        onClick={() => setUserExpanded(!showAll)}
        className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[12px] text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
      >
        <ChevronRightIcon
          className={`size-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-240 ease-(--ease-spring-snappy) motion-reduce:transition-none ${
            isHeaderExpanded ? "rotate-90" : ""
          }`}
        />
        <span className="truncate">{summaryLabel}</span>
        <DiffStats additions={totalStats.additions} deletions={totalStats.deletions} />
        {isPendingOrStreaming && (startedAt || durationMs !== undefined) ? (
          <>
            <span className="text-muted-foreground/50">·</span>
            <ProcessDurationText
              startedAt={startedAt}
              completedAt={completedAt}
              durationMs={durationMs}
              live={true}
            />
          </>
        ) : null}
      </button>

      {userExpanded !== null || visibleItems.length > 0 ? (
        <AnimatedDisclosure open={visibleItems.length > 0}>
          <div className="space-y-0.5 pl-1">
            {(visibleItems.length > 0 ? visibleItems : groupedItems).map((item) =>
              item.kind === "step" ? (
                <ProcessStepRow
                  key={item.step.id}
                  step={item.step}
                  turnLive={isPendingOrStreaming}
                  isChinese={isChinese}
                />
              ) : (
                <ProcessActionGroupRow
                  key={item.id}
                  group={item}
                  turnLive={isPendingOrStreaming}
                  isChinese={isChinese}
                />
              ),
            )}
          </div>
        </AnimatedDisclosure>
      ) : null}
    </div>
  );
}
