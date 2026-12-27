import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type EnvironmentId,
  type OrchestrationV2SubagentStep,
  type OrchestrationV2SubagentStepKind,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import {
  extractSubagentActivityFromThread,
  formatCompactTokens,
  type ExtractedSubagentActivity,
} from "@t3tools/shared/subagentSteps";
import { useGT } from "gt-react";
import {
  ActivityIcon,
  AlertCircleIcon,
  ArrowUpRightIcon,
  BotIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CopyIcon,
  EyeIcon,
  FilePenLineIcon,
  FileTextIcon,
  FolderGit2Icon,
  GitForkIcon,
  GlobeIcon,
  LayersIcon,
  Loader2Icon,
  LocateFixedIcon,
  MessagesSquareIcon,
  NetworkIcon,
  RotateCcwIcon,
  SearchIcon,
  ShieldAlertIcon,
  SquareIcon,
  TerminalIcon,
  WrenchIcon,
  XCircleIcon,
} from "lucide-react";
import { lazy, memo, Suspense, useEffect, useState, type ReactNode } from "react";
import { ComposerHandleContext } from "../../composerHandleContext";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import { BreathingStatusDot } from "~/components/BreathingStatusDot";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import {
  useQuietThreadProjection,
  useQuietThreadShell,
  useThreadStatus,
} from "../../state/entities";
import type { ChatViewBotModeConfig } from "../ChatView";
import { SessionErrorBoundary } from "../SessionErrorBoundary";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { BackgroundThreadContext } from "./backgroundThread";
import {
  branchTiming,
  canOpenParallelBranch,
  isParallelBranchExpanded,
  mapOrchestrationRunStatusToBranchStatus,
  resolveBranchDialogLiveState,
  resolveBranchEmbeddedTarget,
  stripSwarmSentinel,
  summarizeParallelRun,
  type EmbeddedBranchThreadTarget,
  type ParallelBranchModel,
  type ParallelBranchPhase,
  type ParallelRunHeaderState,
  type ResolvedParallelBranch,
} from "./ParallelSubagentRunCard.logic";
import { subscribeLocateFleetBatch } from "./fleetLocate";
import { subagentGroupTiming } from "./TimelineV2EventRow.logic";
import { SubagentElapsed } from "./V2LifecycleRow";

const EmbeddedChatView = lazy(() => import("../ChatView"));

function branchLineClass(phase: ParallelBranchPhase): string {
  switch (phase) {
    case "working":
      return "border-info/60";
    case "approval":
      return "border-warning/70";
    case "retrying":
    case "failed":
      return "border-destructive/65";
    case "done":
      return "border-success/65";
    case "queued":
    case "stopped":
      return "border-border";
  }
}

function BranchStatusIcon({ phase }: { readonly phase: ParallelBranchPhase }) {
  switch (phase) {
    case "working":
    case "retrying":
      return (
        <span className="relative flex size-4 shrink-0 items-center justify-center">
          <Loader2Icon
            aria-hidden
            className={cn(
              "size-3.5 animate-spin motion-reduce:animate-none",
              phase === "retrying" ? "text-destructive" : "text-info",
            )}
          />
        </span>
      );
    case "approval":
      return (
        <span className="flex size-4 shrink-0 items-center justify-center text-warning">
          <ShieldAlertIcon aria-hidden className="size-3.5" />
        </span>
      );
    case "done":
      return (
        <span className="flex size-4 shrink-0 items-center justify-center text-success">
          <CheckCircle2Icon aria-hidden className="size-3.5 fill-success/15" />
        </span>
      );
    case "failed":
      return (
        <span className="flex size-4 shrink-0 items-center justify-center text-destructive">
          <XCircleIcon aria-hidden className="size-3.5 fill-destructive/15" />
        </span>
      );
    case "queued":
      return (
        <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
          <ClockIcon aria-hidden className="size-3.5" />
        </span>
      );
    case "stopped":
      return (
        <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground/70">
          <SquareIcon aria-hidden className="size-2.5 fill-current" />
        </span>
      );
  }
}

function phaseLabel(phase: ParallelBranchPhase, gt: ReturnType<typeof useGT>): string {
  switch (phase) {
    case "working":
      return gt("Working");
    case "approval":
      return gt("Needs approval");
    case "retrying":
      return gt("Retrying");
    case "done":
      return gt("Completed");
    case "failed":
      return gt("Failed");
    case "queued":
      return gt("Queued");
    case "stopped":
      return gt("Stopped");
  }
}

function StepKindIcon({
  kind,
  status,
}: {
  readonly kind: OrchestrationV2SubagentStepKind;
  readonly status: OrchestrationV2SubagentStep["status"];
}) {
  const isRetrying = status === "retrying";
  const isFailed = status === "failed";
  const isRunning = status === "running";
  const tone =
    isRetrying || isFailed
      ? "text-destructive"
      : kind === "approval"
        ? "text-warning"
        : isRunning
          ? "text-info"
          : "text-muted-foreground/80";

  if (kind === "retry") {
    return isRetrying || isFailed ? (
      <AlertCircleIcon aria-hidden className={cn("size-3.5 shrink-0", tone)} />
    ) : (
      <RotateCcwIcon aria-hidden className={cn("size-3.5 shrink-0", tone)} />
    );
  }

  switch (kind) {
    case "search":
      return <SearchIcon aria-hidden className={cn("size-3.5 shrink-0", tone)} />;
    case "web":
      return <GlobeIcon aria-hidden className={cn("size-3.5 shrink-0", tone)} />;
    case "read":
      return <FileTextIcon aria-hidden className={cn("size-3.5 shrink-0", tone)} />;
    case "edit":
      return <FilePenLineIcon aria-hidden className={cn("size-3.5 shrink-0", tone)} />;
    case "command":
      return <TerminalIcon aria-hidden className={cn("size-3.5 shrink-0", tone)} />;
    case "approval":
      return <ShieldAlertIcon aria-hidden className={cn("size-3.5 shrink-0", tone)} />;
    case "thinking":
      return <ActivityIcon aria-hidden className={cn("size-3.5 shrink-0", tone)} />;
    case "tool":
    default:
      return <WrenchIcon aria-hidden className={cn("size-3.5 shrink-0", tone)} />;
  }
}

function HeaderStatusPill({ state }: { readonly state: ParallelRunHeaderState }) {
  const gt = useGT();
  switch (state.kind) {
    case "approval":
      return (
        <span
          role="status"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-warning/35 bg-warning/10 px-2.5 py-0.5 text-2xs font-medium text-warning tabular-nums"
        >
          <span className="size-1.5 rounded-full bg-warning animate-status-pulse motion-reduce:animate-none" />
          {gt("{count} needs approval", { count: state.count })}
        </span>
      );
    case "working":
      return (
        <span
          ref={observeVisibleAnimation}
          data-visible-animation=""
          role="status"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-info/30 bg-info/10 px-2.5 py-0.5 text-2xs font-medium text-info tabular-nums motion-safe:animate-status-breathe"
        >
          <BreathingStatusDot
            observe={false}
            className="size-1.5"
            dotClassName="bg-info"
            haloClassName="bg-info/45"
          />
          {gt("{count} working", { count: state.count })}
        </span>
      );
    case "failed":
      return (
        <span
          role="status"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-destructive/30 bg-destructive/10 px-2.5 py-0.5 text-2xs font-medium text-destructive tabular-nums"
        >
          <span className="size-1.5 rounded-full bg-destructive" />
          {gt("{count} failed", { count: state.failedCount })}
        </span>
      );
    case "stopped":
      return (
        <span
          role="status"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-muted/60 px-2.5 py-0.5 text-2xs font-medium text-muted-foreground"
        >
          {gt("Stopped")}
        </span>
      );
    case "done":
      return (
        <span
          role="status"
          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-success/30 bg-success/10 px-2.5 py-0.5 text-2xs font-medium text-success"
        >
          <CheckIcon aria-hidden className="size-3" />
          {gt("Done")}
        </span>
      );
  }
}

function ParallelBranchDetailDialog({
  resolved,
  environmentId,
  onClose,
  onOpenThread,
}: {
  readonly resolved: ResolvedParallelBranch | null;
  readonly environmentId?: EnvironmentId | undefined;
  readonly onClose: () => void;
  readonly onOpenThread?: ((threadId: ThreadId, environmentId?: EnvironmentId) => void) | undefined;
}) {
  const embeddedTarget =
    resolved !== null ? resolveBranchEmbeddedTarget(resolved.branch, environmentId) : null;

  return (
    <Dialog
      open={resolved !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup
        className={
          embeddedTarget !== null
            ? "h-[min(86dvh,54rem)] max-h-[calc(100dvh-2rem)] w-[min(94vw,60rem)] max-w-5xl overflow-hidden"
            : "max-h-[85dvh] max-w-3xl"
        }
      >
        {resolved !== null ? (
          embeddedTarget !== null ? (
            <ParallelBranchLiveDetailContent
              resolved={resolved}
              target={embeddedTarget}
              onClose={onClose}
              onOpenThread={onOpenThread}
            />
          ) : (
            <ParallelBranchStaticDetailContent
              resolved={resolved}
              onClose={onClose}
              onOpenThread={onOpenThread}
            />
          )
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function ParallelBranchDetailHeader({
  branch,
  phase,
  timing,
  actionCount,
  tokenCount,
  compact = false,
  openSession,
}: {
  readonly branch: ParallelBranchModel;
  readonly phase: ParallelBranchPhase;
  readonly timing: ReturnType<typeof branchTiming>;
  readonly actionCount: number;
  readonly tokenCount: number;
  readonly compact?: boolean | undefined;
  readonly openSession: (() => void) | null;
}) {
  const gt = useGT();
  const active =
    phase === "working" || phase === "approval" || phase === "retrying" || phase === "queued";

  return (
    <DialogHeader>
      <div className="flex items-start justify-between gap-3 pr-8">
        <div className="min-w-0 space-y-1.5">
          <div className="flex items-center gap-2">
            <BranchStatusIcon phase={phase} />
            <DialogTitle>
              <span className={cn(compact && "line-clamp-1 text-base leading-snug")}>
                {branch.title}
              </span>
            </DialogTitle>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
            <span className="rounded-full border border-border/70 bg-muted/50 px-2 py-0.5 font-medium text-foreground/90">
              {phaseLabel(phase, gt)}
            </span>
            {branch.targetLabel ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-muted/40 px-2 py-0.5">
                {branch.targetKind === "bot" ? (
                  <BotIcon aria-hidden className="size-3" />
                ) : (
                  <FolderGit2Icon aria-hidden className="size-3" />
                )}
                {branch.targetLabel}
              </span>
            ) : null}
            {branch.modelLabel ? (
              <span className="rounded-full border border-border/70 bg-muted/40 px-2 py-0.5 font-mono">
                {branch.modelLabel}
              </span>
            ) : null}
            {branch.remote ? (
              <span>{gt("on {environment}", { environment: branch.remote.label })}</span>
            ) : null}
            {compact ? (
              <span className="inline-flex flex-wrap items-center gap-2 pl-1 font-mono tabular-nums text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <ClockIcon aria-hidden className="size-3" />
                  <SubagentElapsed agent={timing} />
                </span>
                {actionCount > 0 ? (
                  <span>
                    {gt("Actions")} {actionCount}
                  </span>
                ) : null}
                {tokenCount > 0 ? (
                  <span>
                    {gt("Tokens")} {formatCompactTokens(tokenCount)}
                  </span>
                ) : null}
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {branch.onStop && active ? (
            <button
              type="button"
              disabled={branch.stopping}
              onClick={branch.onStop}
              aria-label={gt("Stop")}
              className="inline-flex size-5 items-center justify-center rounded text-muted-foreground/70 transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
            >
              <SquareIcon aria-hidden className="size-2.5 fill-current" />
            </button>
          ) : null}

          {branch.onRetry ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={branch.retrying}
              onClick={branch.onRetry}
            >
              <RotateCcwIcon aria-hidden className="size-3" />
              {branch.retrying ? gt("Retrying...") : gt("Retry")}
            </Button>
          ) : null}
          {openSession ? (
            <Button type="button" size="xs" variant="default" onClick={openSession}>
              <ArrowUpRightIcon aria-hidden className="size-3.5" />
              {gt("Open chat")}
            </Button>
          ) : null}
        </div>
      </div>
    </DialogHeader>
  );
}

function ParallelBranchStaticBody({
  resolved,
  phase,
  timing,
  actionCount,
  tokenCount,
  showMetrics = true,
}: {
  readonly resolved: ResolvedParallelBranch;
  readonly phase: ParallelBranchPhase;
  readonly timing: ReturnType<typeof branchTiming>;
  readonly actionCount: number;
  readonly tokenCount: number;
  readonly showMetrics?: boolean | undefined;
}) {
  const gt = useGT();
  const [copied, setCopied] = useState(false);

  const { branch, steps } = resolved;
  const fullResult = stripSwarmSentinel(branch.result) ?? branch.progress?.trim() ?? null;
  const promptText = branch.prompt?.trim() || null;

  const copyResult = () => {
    if (!fullResult || typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(fullResult).then(() => {
      setCopied(true);
    });
  };

  return (
    <DialogPanel>
      <div className="space-y-4">
        {showMetrics ? (
          <div className="flex flex-wrap items-center divide-x divide-border/70 rounded-xl border border-border/60 bg-muted/30 px-3 py-2">
            <div className="pr-4">
              <div className="text-3xs text-muted-foreground">{gt("Time")}</div>
              <div className="font-mono text-xs font-medium text-foreground tabular-nums">
                <SubagentElapsed agent={timing} />
              </div>
            </div>
            <div className="px-4">
              <div className="text-3xs text-muted-foreground">{gt("Actions")}</div>
              <div className="font-mono text-xs font-medium text-foreground tabular-nums">
                {actionCount}
              </div>
            </div>
            {tokenCount > 0 ? (
              <div className="px-4">
                <div className="text-3xs text-muted-foreground">{gt("Tokens")}</div>
                <div className="font-mono text-xs font-medium text-foreground tabular-nums">
                  {formatCompactTokens(tokenCount)}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {promptText ? (
          <section className="space-y-1.5">
            <h4 className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
              {gt("Task prompt")}
            </h4>
            <div className="max-h-48 overflow-auto rounded-xl border border-border/60 bg-muted/25 p-3 text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground/90 select-text">
              {promptText}
            </div>
          </section>
        ) : null}

        {steps.length > 0 ? (
          <section className="space-y-1.5">
            <h4 className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
              {gt("Steps")}
            </h4>
            <div className="space-y-1.5 rounded-xl border border-border/60 bg-background p-3">
              {steps.map((step) => {
                const isAlert = step.status === "retrying" || step.status === "failed";
                return (
                  <div key={step.id} className="flex items-start gap-2 text-xs">
                    <span className="mt-0.5">
                      <StepKindIcon kind={step.kind} status={step.status} />
                    </span>
                    <span
                      className={cn(
                        "min-w-0 flex-1 break-words leading-snug",
                        isAlert
                          ? "font-medium text-destructive"
                          : step.kind === "approval"
                            ? "font-medium text-warning"
                            : step.status === "running"
                              ? "text-foreground"
                              : "text-muted-foreground",
                      )}
                    >
                      {step.label}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        <section className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
              {phase === "failed" ? gt("Error output") : gt("Output")}
            </h4>
            {fullResult ? (
              <Button type="button" size="xs" variant="ghost" onClick={copyResult}>
                {copied ? (
                  <CheckIcon aria-hidden className="size-3 text-success" />
                ) : (
                  <CopyIcon aria-hidden className="size-3" />
                )}
                {copied ? gt("Copied") : gt("Copy")}
              </Button>
            ) : null}
          </div>
          {fullResult ? (
            <div
              className={cn(
                "rounded-xl border p-3.5 text-xs leading-relaxed whitespace-pre-wrap break-words select-text",
                phase === "failed"
                  ? "border-destructive/30 bg-destructive/5 text-destructive"
                  : "border-border/60 bg-background text-foreground",
              )}
            >
              {fullResult}
            </div>
          ) : (
            <p className="rounded-xl border border-dashed border-border/70 p-3 text-xs text-muted-foreground">
              {gt("No final output recorded yet.")}
            </p>
          )}
        </section>
      </div>
    </DialogPanel>
  );
}

function ParallelBranchStaticDetailContent({
  resolved,
  onClose,
  onOpenThread,
}: {
  readonly resolved: ResolvedParallelBranch;
  readonly onClose: () => void;
  readonly onOpenThread?: ((threadId: ThreadId, environmentId?: EnvironmentId) => void) | undefined;
}) {
  const { branch, phase, actionCount, tokenCount } = resolved;
  const openTarget = onOpenThread ? canOpenParallelBranch(branch) : null;
  const openSession = branch.onOpen
    ? () => {
        onClose();
        branch.onOpen?.();
      }
    : openTarget && onOpenThread
      ? () => {
          onClose();
          onOpenThread(openTarget.threadId, openTarget.environmentId);
        }
      : null;

  const timing = branchTiming(branch);

  return (
    <>
      <ParallelBranchDetailHeader
        branch={branch}
        phase={phase}
        timing={timing}
        actionCount={actionCount}
        tokenCount={tokenCount}
        openSession={openSession}
      />
      <ParallelBranchStaticBody
        resolved={resolved}
        phase={phase}
        timing={timing}
        actionCount={actionCount}
        tokenCount={tokenCount}
      />
    </>
  );
}

function ParallelBranchLiveDetailContent({
  resolved,
  target,
  onClose,
  onOpenThread,
}: {
  readonly resolved: ResolvedParallelBranch;
  readonly target: EmbeddedBranchThreadTarget;
  readonly onClose: () => void;
  readonly onOpenThread?: ((threadId: ThreadId, environmentId?: EnvironmentId) => void) | undefined;
}) {
  const gt = useGT();
  const { branch } = resolved;
  const targetRef = scopeThreadRef(target.environmentId, target.threadId);
  const shell = useQuietThreadShell(targetRef);
  const threadStructure = useQuietThreadProjection(targetRef);
  const threadStatus = useThreadStatus(targetRef);

  const openSession = branch.onOpen
    ? () => {
        onClose();
        branch.onOpen?.();
      }
    : onOpenThread
      ? () => {
          onClose();
          onOpenThread(target.threadId, target.environmentId);
        }
      : null;

  const projection = threadStructure?.projection ?? null;
  const latestRun = projection?.runs.at(-1);
  const liveActivity = projection
    ? extractSubagentActivityFromThread({
        turnItems: projection.turnItems,
        providerTurns: projection.providerTurns,
        runtimeRequests: projection.runtimeRequests,
        subagentStatus: mapOrchestrationRunStatusToBranchStatus(latestRun?.status) ?? branch.status,
      })
    : undefined;
  const liveState = resolveBranchDialogLiveState({
    resolved,
    latestRunStatus: latestRun?.status,
    latestRunStartedAt: latestRun?.startedAt,
    latestRunCompletedAt: latestRun?.completedAt,
    liveActivity,
  });

  const embeddedParentPanel: SideChatParentPanel = {
    openToolDiff: () => {
      openSession?.();
    },
    runShellCommand: () => {},
  };

  const botMode: ChatViewBotModeConfig | undefined = branch.botContext
    ? {
        botId: branch.botContext.botId,
        conversationId: branch.botContext.conversationId,
        botName: branch.botContext.botName,
        hideHeader: true,
        hideSingleRepoControls: true,
      }
    : undefined;

  const threadReady = shell !== null || projection !== null;
  const threadDeleted = !threadReady && threadStatus === "deleted";

  return (
    <>
      <ParallelBranchDetailHeader
        branch={branch}
        phase={liveState.phase}
        timing={liveState.timing}
        actionCount={liveState.actionCount}
        tokenCount={liveState.tokenCount}
        compact
        openSession={openSession}
      />

      {threadDeleted ? (
        <ParallelBranchStaticBody
          resolved={resolved}
          phase={liveState.phase}
          timing={liveState.timing}
          actionCount={liveState.actionCount}
          tokenCount={liveState.tokenCount}
          showMetrics={false}
        />
      ) : !threadReady ? (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 border-t border-border/60 bg-background p-6 text-xs text-muted-foreground">
          <Loader2Icon aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
          <span>{gt("Loading...")}</span>
        </div>
      ) : (
        <div
          data-side-chat-pane={target.threadId}
          data-branch-embedded-chat=""
          className="flex min-h-0 flex-1 flex-col overflow-hidden border-t border-border/60 bg-background"
        >
          <SessionErrorBoundary resetKeys={[target.environmentId, target.threadId]} compact>
            <BackgroundThreadContext value>
              <ComposerHandleContext value={null}>
                <Suspense
                  fallback={
                    <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
                      <Loader2Icon
                        aria-hidden
                        className="size-4 animate-spin motion-reduce:animate-none"
                      />
                      <span>{gt("Loading...")}</span>
                    </div>
                  }
                >
                  <EmbeddedChatView
                    environmentId={target.environmentId}
                    threadId={target.threadId}
                    routeKind="server"
                    embedded={embeddedParentPanel}
                    {...(botMode ? { botMode } : {})}
                  />
                </Suspense>
              </ComposerHandleContext>
            </BackgroundThreadContext>
          </SessionErrorBoundary>
        </div>
      )}
    </>
  );
}

const ParallelBranchItem = memo(function ParallelBranchItem({
  resolved,
  isLast,
  expanded,
  extraContent,
  onToggleExpand,
  onInspectDetail,
  onOpenThread,
}: {
  readonly resolved: ResolvedParallelBranch;
  readonly isLast: boolean;
  readonly expanded: boolean;
  readonly extraContent?: ReactNode | undefined;
  readonly onToggleExpand: () => void;
  readonly onInspectDetail: () => void;
  readonly onOpenThread?: ((threadId: ThreadId, environmentId?: EnvironmentId) => void) | undefined;
}) {
  const gt = useGT();
  const { branch, phase, active, visibleSteps, outcomeSummary } = resolved;
  const openTarget = onOpenThread ? canOpenParallelBranch(branch) : null;
  const openSession = branch.onOpen
    ? branch.onOpen
    : openTarget && onOpenThread
      ? () => onOpenThread(openTarget.threadId, openTarget.environmentId)
      : null;
  const hasSteps = visibleSteps.length > 0;
  const hasExtra = extraContent !== undefined && extraContent !== null && extraContent !== false;
  const trimmedPrompt = branch.prompt?.trim() ?? "";
  const canToggleSteps = hasSteps || active || hasExtra || trimmedPrompt.length > 0;
  const lineTone = branchLineClass(phase);
  const showSteps = expanded && canToggleSteps;
  const showOutcome = outcomeSummary !== null && (!showSteps || !active);

  return (
    <div
      data-parallel-branch={branch.id}
      data-branch-phase={phase}
      className={cn("relative pl-5", !isLast && "pb-3")}
    >
      {/* Continuous trunk to subsequent sibling branches */}
      {!isLast ? (
        <span
          aria-hidden
          className="pointer-events-none absolute top-0 bottom-0 left-2 w-px bg-border/80"
        />
      ) : null}

      {/* Colored L-connector into this branch header */}
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute top-0 left-2 h-3.5 w-3.5 rounded-bl-lg border-b border-l transition-colors duration-200 motion-reduce:transition-none",
          lineTone,
        )}
      />

      {/* Branch header row */}
      <div className="group/branch flex min-h-7 items-center gap-2">
        <BranchStatusIcon phase={phase} />

        <button
          type="button"
          onClick={() => {
            if (canToggleSteps) {
              onToggleExpand();
            } else {
              onInspectDetail();
            }
          }}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
        >
          <span className="min-w-0 truncate text-xs font-medium text-foreground">
            {branch.title}
          </span>
          {branch.badgeLabel ? (
            <span className="shrink-0 rounded bg-info/12 px-1 py-0.5 font-mono text-3xs font-medium text-info">
              {branch.badgeLabel}
            </span>
          ) : null}
          {branch.targetLabel ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded bg-muted/70 px-1.5 py-0.5 text-3xs text-muted-foreground">
              {branch.targetKind === "bot" ? (
                <BotIcon aria-hidden className="size-2.5" />
              ) : (
                <FolderGit2Icon aria-hidden className="size-2.5" />
              )}
              <span className="max-w-24 truncate">{branch.targetLabel}</span>
            </span>
          ) : null}
          {branch.remote ? (
            <span className="shrink-0 text-2xs text-muted-foreground">
              {gt("on {environment}", { environment: branch.remote.label })}
            </span>
          ) : null}
        </button>

        <span className="flex shrink-0 items-center gap-1">
          <span className="mr-0.5 font-mono text-2xs text-muted-foreground tabular-nums">
            <SubagentElapsed agent={branchTiming(branch)} />
          </span>

          {branch.onStop && active ? (
            <button
              type="button"
              disabled={branch.stopping}
              onClick={branch.onStop}
              aria-label={gt("Stop")}
              className="inline-flex size-5 items-center justify-center rounded text-muted-foreground/70 transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
            >
              <SquareIcon aria-hidden className="size-2.5 fill-current" />
            </button>
          ) : null}

          {branch.onRetry ? (
            <button
              type="button"
              disabled={branch.retrying}
              onClick={branch.onRetry}
              aria-label={gt("Retry {title}", { title: branch.title })}
              className="inline-flex size-5 items-center justify-center rounded text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
            >
              <RotateCcwIcon aria-hidden className="size-3" />
            </button>
          ) : null}

          <button
            type="button"
            onClick={onInspectDetail}
            aria-label={gt("View details for {title}", { title: branch.title })}
            className="inline-flex size-5 items-center justify-center rounded text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
          >
            <EyeIcon aria-hidden className="size-3.5" />
          </button>

          {openSession ? (
            <button
              type="button"
              onClick={openSession}
              aria-label={gt("Open {title}", { title: branch.title })}
              className="inline-flex size-5 items-center justify-center rounded text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
            >
              <ArrowUpRightIcon aria-hidden className="size-3.5" />
            </button>
          ) : null}

          {canToggleSteps ? (
            <button
              type="button"
              onClick={onToggleExpand}
              aria-expanded={showSteps}
              aria-label={
                showSteps
                  ? gt("Hide steps for {title}", { title: branch.title })
                  : gt("Show steps for {title}", { title: branch.title })
              }
              className="inline-flex size-5 items-center justify-center rounded text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
            >
              {showSteps ? (
                <ChevronDownIcon aria-hidden className="size-3.5" />
              ) : (
                <ChevronRightIcon aria-hidden className="size-3.5" />
              )}
            </button>
          ) : null}
        </span>
      </div>

      {/* Nested step tree (auto-open while active, collapsible when completed) */}
      {showSteps ? (
        <div className="relative mt-1 ml-[7px] space-y-1.5 pl-4">
          {visibleSteps.length > 0 ? (
            visibleSteps.map((step, stepIndex) => {
              const stepIsLast = stepIndex === visibleSteps.length - 1 && !showOutcome;
              const isStepRetrying = step.status === "retrying" || step.status === "failed";
              const isStepRunning = step.status === "running";
              const connectorTone = isStepRetrying
                ? "border-destructive/65"
                : step.kind === "approval"
                  ? "border-warning/70"
                  : phase === "done"
                    ? "border-success/55"
                    : "border-info/45";
              return (
                <div key={step.id} className="relative flex min-h-5 items-center gap-2">
                  {/* Vertical continuation spine for nested steps */}
                  {!stepIsLast ? (
                    <span
                      aria-hidden
                      className={cn(
                        "pointer-events-none absolute -left-4 top-0 -bottom-2 w-px",
                        phase === "done" ? "bg-success/35" : "bg-info/30",
                      )}
                    />
                  ) : null}
                  {/* Curved branch connector into each step */}
                  <span
                    aria-hidden
                    className={cn(
                      "pointer-events-none absolute -left-4 -top-1 h-3.5 w-3 rounded-bl-md border-b border-l transition-colors duration-200 motion-reduce:transition-none",
                      connectorTone,
                    )}
                  />
                  <StepKindIcon kind={step.kind} status={step.status} />
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate text-2xs leading-snug",
                      isStepRetrying
                        ? "font-medium text-destructive"
                        : step.kind === "approval"
                          ? "font-medium text-warning"
                          : isStepRunning
                            ? "text-foreground/90"
                            : "text-muted-foreground",
                    )}
                  >
                    {step.label}
                  </span>
                </div>
              );
            })
          ) : trimmedPrompt.length > 0 ? (
            <div className="relative flex min-h-5 items-center gap-2">
              {active ? (
                <Loader2Icon
                  aria-hidden
                  className="size-3 shrink-0 animate-spin text-info/70 motion-reduce:animate-none"
                />
              ) : (
                <FileTextIcon aria-hidden className="size-3 shrink-0 text-muted-foreground/75" />
              )}
              <span className="min-w-0 flex-1 truncate text-2xs leading-snug text-muted-foreground">
                {trimmedPrompt}
              </span>
            </div>
          ) : (
            <div className="relative flex min-h-5 items-center gap-2">
              <span
                aria-hidden
                className="pointer-events-none absolute -left-4 -top-1 h-3.5 w-3 rounded-bl-md border-b border-l border-info/45"
              />
              <Loader2Icon
                aria-hidden
                className="size-3 shrink-0 animate-spin text-info/70 motion-reduce:animate-none"
              />
              <span className="h-2 w-28 rounded-full bg-muted animate-skeleton motion-reduce:animate-none" />
            </div>
          )}
          {hasExtra ? <div className="pt-1">{extraContent}</div> : null}
        </div>
      ) : null}

      {/* Concise single-line outcome under settled branch; click opens full details in place */}
      {showOutcome ? (
        <div className="relative mt-1.5 ml-[7px] flex items-center gap-2 pl-4">
          <span
            aria-hidden
            className={cn(
              "pointer-events-none absolute -left-4 -top-2.5 h-5 w-3.5 rounded-bl-md border-b border-l",
              phase === "failed" ? "border-destructive/65" : "border-success/65",
            )}
          />
          <button
            type="button"
            onClick={onInspectDetail}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
          >
            {phase === "failed" ? (
              <XCircleIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />
            ) : (
              <CheckCircle2Icon
                aria-hidden
                className="size-3.5 shrink-0 fill-success/15 text-success"
              />
            )}
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-2xs font-medium",
                phase === "failed" ? "text-destructive" : "text-success",
              )}
            >
              {outcomeSummary}
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
});

export interface ParallelSubagentRunCardProps {
  readonly branches: ReadonlyArray<ParallelBranchModel>;
  readonly environmentId?: EnvironmentId | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly liveActivityById?: ReadonlyMap<string, ExtractedSubagentActivity> | undefined;
  readonly presentation?: "agents" | "sessions" | undefined;
  readonly goalLabel?: string | null | undefined;
  readonly canStop?: boolean | undefined;
  readonly stopping?: boolean | undefined;
  readonly onStopAll?: (() => void) | undefined;
  readonly onRetryFailed?: (() => void) | undefined;
  readonly retrying?: boolean | undefined;
  readonly onLocateInChat?: (() => void) | undefined;
  readonly onOpenThread?: ((threadId: ThreadId, environmentId?: EnvironmentId) => void) | undefined;
  readonly onOpenFleetBoard?: (() => void) | undefined;
  readonly onLayoutChange?: (() => void) | undefined;
  readonly renderBranchExtra?: ((branch: ParallelBranchModel) => ReactNode) | undefined;
  readonly className?: string | undefined;
  readonly defaultCollapsed?: boolean | undefined;
  readonly initialExpandedBranchIds?: ReadonlyArray<string> | undefined;
}

export const ParallelSubagentRunCard = memo(function ParallelSubagentRunCard({
  branches,
  environmentId,
  threadRef,
  liveActivityById,
  presentation = "agents",
  goalLabel,
  canStop = false,
  stopping = false,
  onStopAll,
  onRetryFailed,
  retrying = false,
  onLocateInChat,
  onOpenThread,
  onOpenFleetBoard,
  onLayoutChange,
  renderBranchExtra,
  className,
  defaultCollapsed = false,
  initialExpandedBranchIds,
}: ParallelSubagentRunCardProps) {
  const gt = useGT();
  const [cardCollapsed, setCardCollapsed] = useState(defaultCollapsed);
  const [locateHighlighted, setLocateHighlighted] = useState(false);
  const [detailBranchId, setDetailBranchId] = useState<string | null>(null);
  const [userOverrides, setUserOverrides] = useState<ReadonlyMap<string, boolean>>(() => {
    if (!initialExpandedBranchIds || initialExpandedBranchIds.length === 0) {
      return new Map();
    }
    return new Map(initialExpandedBranchIds.map((id) => [id, true] as const));
  });

  const summary = summarizeParallelRun(branches, liveActivityById);
  const groupTiming = subagentGroupTiming(branches);
  const totalBranchCount = branches.length + summary.fleetQueuedCount;
  const effectiveGoal = goalLabel?.trim() || summary.fleetGoal;
  const isSessions = presentation === "sessions";
  const detailBranch =
    detailBranchId === null
      ? null
      : (summary.branches.find((candidate) => candidate.branch.id === detailBranchId) ?? null);

  const toggleBranch = (branchId: string, currentlyExpanded: boolean) => {
    onLayoutChange?.();
    setUserOverrides((previous) => {
      const next = new Map(previous);
      next.set(branchId, !currentlyExpanded);
      return next;
    });
  };

  const toggleCard = () => {
    onLayoutChange?.();
    setCardCollapsed((previous) => !previous);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to Fleet Board locate requests to expand and briefly highlight the matching card.
  useEffect(() => {
    const batchId = summary.fleetBatchId;
    if (!threadRef || !batchId) return;
    let highlightTimer: number | null = null;
    const unsubscribe = subscribeLocateFleetBatch(threadRef, (targetBatchId) => {
      if (targetBatchId !== batchId) return;
      setCardCollapsed(false);
      setLocateHighlighted(true);
      if (highlightTimer !== null) window.clearTimeout(highlightTimer);
      highlightTimer = window.setTimeout(() => {
        highlightTimer = null;
        setLocateHighlighted(false);
      }, 1600);
    });
    return () => {
      unsubscribe();
      if (highlightTimer !== null) window.clearTimeout(highlightTimer);
    };
  }, [threadRef, summary.fleetBatchId]);

  const activeRanks: number[] = [];
  let nextActiveRank = 0;
  for (const candidate of summary.branches) {
    if (candidate.active) {
      activeRanks.push(nextActiveRank);
      nextActiveRank += 1;
    } else {
      activeRanks.push(-1);
    }
  }

  return (
    <section
      data-subagent-group
      data-parallel-run-card
      data-fleet-batch-id={summary.fleetBatchId ?? undefined}
      aria-label={
        isSessions
          ? gt("{count} sessions in parallel", { count: totalBranchCount })
          : gt("{count} agents in parallel", { count: totalBranchCount })
      }
      className={cn(
        "my-1.5 overflow-hidden rounded-2xl border border-border/75 bg-muted/35 p-2.5 shadow-2xs transition-[box-shadow,border-color] duration-300 dark:bg-card/55",
        locateHighlighted && "border-info/70 ring-2 ring-info/35",
        className,
      )}
    >
      {/* Top header */}
      <div className="flex items-center gap-2.5 px-1 pb-2">
        <button
          type="button"
          onClick={toggleCard}
          aria-expanded={!cardCollapsed}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
        >
          <span
            aria-hidden
            className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-foreground text-background shadow-2xs"
          >
            {summary.hasFleet ? (
              <NetworkIcon className="size-4" />
            ) : isSessions ? (
              <MessagesSquareIcon className="size-4" />
            ) : (
              <LayersIcon className="size-4" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-semibold text-foreground">
              {summary.hasFleet
                ? gt("Parallel fleet")
                : isSessions
                  ? gt("Parallel sessions")
                  : gt("Parallel run")}
            </span>
            <span className="block truncate text-2xs text-muted-foreground">
              {summary.fleetQueuedCount > 0
                ? gt("{count} agents in parallel · {queued} queued", {
                    count: totalBranchCount,
                    queued: summary.fleetQueuedCount,
                  })
                : isSessions
                  ? gt("{count} sessions in parallel", { count: totalBranchCount })
                  : gt("{count} agents in parallel", { count: totalBranchCount })}
            </span>
          </span>
        </button>

        <HeaderStatusPill state={summary.headerState} />

        <button
          type="button"
          onClick={toggleCard}
          aria-expanded={!cardCollapsed}
          aria-label={cardCollapsed ? gt("Expand parallel run") : gt("Collapse parallel run")}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3.5 transition-transform duration-180 motion-reduce:transition-none",
              cardCollapsed && "-rotate-90",
            )}
          />
        </button>
      </div>

      {!cardCollapsed ? (
        <>
          {/* Inner tree canvas */}
          <div className="rounded-xl border border-border/65 bg-background px-3.5 py-3 shadow-2xs dark:bg-background/80">
            {/* Root goal / split indicator */}
            <div className="mb-2.5 space-y-1">
              {effectiveGoal ? (
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden
                    className="ml-[5px] size-2 shrink-0 rounded-full bg-foreground"
                  />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                    {effectiveGoal}
                  </span>
                </div>
              ) : null}
              <div className="flex items-center gap-2 text-2xs text-muted-foreground">
                <GitForkIcon aria-hidden className="ml-[1.5px] size-3.5 shrink-0 rotate-180" />
                <span>
                  {isSessions
                    ? gt("Split into {count} parallel sessions", { count: totalBranchCount })
                    : gt("Split into {count} parallel tasks", { count: totalBranchCount })}
                </span>
              </div>
            </div>

            {/* Parallel branches */}
            <div>
              {summary.branches.map((resolved, index) => {
                const activeRank = activeRanks[index] ?? -1;
                const expanded = isParallelBranchExpanded({
                  branchId: resolved.branch.id,
                  resolved,
                  activeRank,
                  userOverrides,
                });
                const isLast =
                  index === summary.branches.length - 1 && summary.fleetQueuedCount === 0;
                return (
                  <ParallelBranchItem
                    key={resolved.branch.id}
                    resolved={resolved}
                    isLast={isLast}
                    expanded={expanded}
                    extraContent={renderBranchExtra?.(resolved.branch)}
                    onToggleExpand={() => toggleBranch(resolved.branch.id, expanded)}
                    onInspectDetail={() => setDetailBranchId(resolved.branch.id)}
                    onOpenThread={onOpenThread}
                  />
                );
              })}

              {summary.fleetQueuedCount > 0 ? (
                <div className="relative pl-5">
                  <span
                    aria-hidden
                    className="pointer-events-none absolute top-0 left-2 h-3.5 w-3.5 rounded-bl-lg border-b border-l border-border"
                  />
                  <div className="flex min-h-7 items-center gap-2 text-2xs text-muted-foreground">
                    <ClockIcon aria-hidden className="size-3.5 shrink-0" />
                    <span>
                      {gt("{count} more tasks queued", { count: summary.fleetQueuedCount })}
                    </span>
                  </div>
                </div>
              ) : null}
            </div>
          </div>

          {/* Footer telemetry bar */}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1">
            <div className="flex items-center divide-x divide-border/70">
              <div className="pr-3">
                <div className="text-3xs leading-tight text-muted-foreground">{gt("Time")}</div>
                <div className="font-mono text-xs font-medium text-foreground tabular-nums">
                  <SubagentElapsed agent={groupTiming} />
                </div>
              </div>

              {summary.totalActions > 0 || summary.isActive ? (
                <div className="px-3">
                  <div className="text-3xs leading-tight text-muted-foreground">
                    {gt("Actions")}
                  </div>
                  <div className="font-mono text-xs font-medium text-foreground tabular-nums">
                    {summary.totalActions}
                  </div>
                </div>
              ) : null}

              {summary.totalTokens > 0 ? (
                <div className="px-3">
                  <div className="text-3xs leading-tight text-muted-foreground">{gt("Tokens")}</div>
                  <div className="font-mono text-xs font-medium text-foreground tabular-nums">
                    {formatCompactTokens(summary.totalTokens)}
                  </div>
                </div>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {onLocateInChat ? (
                <button
                  type="button"
                  onClick={onLocateInChat}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-1 text-2xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
                >
                  <LocateFixedIcon aria-hidden className="size-3 text-muted-foreground" />
                  {gt("Locate in chat")}
                </button>
              ) : null}

              {onRetryFailed ? (
                <button
                  type="button"
                  disabled={retrying}
                  onClick={onRetryFailed}
                  className="inline-flex items-center gap-1 rounded-full border border-info/40 bg-info/10 px-2.5 py-1 text-2xs font-medium text-info transition-colors hover:bg-info/15 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
                >
                  <RotateCcwIcon aria-hidden className="size-3" />
                  {gt("Retry failed")}
                </button>
              ) : null}

              {summary.hasFleet && onOpenFleetBoard ? (
                <button
                  type="button"
                  onClick={onOpenFleetBoard}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-1 text-2xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
                >
                  <NetworkIcon aria-hidden className="size-3 text-info" />
                  {gt("Fleet Board")}
                </button>
              ) : null}

              {summary.isActive && canStop && onStopAll ? (
                <button
                  type="button"
                  disabled={stopping}
                  onClick={onStopAll}
                  className="inline-flex min-w-18 items-center justify-center gap-1.5 rounded-full bg-foreground px-3.5 py-1.5 text-xs font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
                >
                  {stopping ? (
                    <Loader2Icon
                      aria-hidden
                      className="size-3 animate-spin motion-reduce:animate-none"
                    />
                  ) : null}
                  {gt("Stop")}
                </button>
              ) : null}
            </div>
          </div>
        </>
      ) : null}

      <ParallelBranchDetailDialog
        resolved={detailBranch}
        environmentId={environmentId}
        onClose={() => setDetailBranchId(null)}
        onOpenThread={onOpenThread}
      />
    </section>
  );
});
