import { stripBotFormFence } from "@t3tools/client-runtime/bot-form-card";
import { MessageId, type RunId, type TurnItemId } from "@t3tools/contracts";
import { canForkProjectedAssistantItem } from "@t3tools/client-runtime/state/thread-workflows";
import { agentWorkingDirectories } from "@t3tools/client-runtime/workspace-basename-lookup";
import { T, useGT, useMessages } from "gt-react";
import { memo, use, useState } from "react";
import { type ChatMessage, type TurnDiffSummary } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import { AssistantMessageMarkdown } from "./AssistantMessageMarkdown";
import { BookmarkPlusIcon, CheckIcon, GitForkIcon, ReplyIcon } from "lucide-react";
import { captureAssistantMessageOpening } from "~/lib/assistantTextSelection";
import { deriveMarkdownAssetTitle, saveToBotvisAsset } from "~/lib/saveToBotvisAsset";
import { responseContextRecord } from "~/lib/composerContextRecords";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Button } from "../ui/button";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { McpAppFrame } from "./McpAppFrame";
import { checkpointFileTotals } from "@t3tools/client-runtime/state/thread-checkpoints";
import { ChangedFilesCard } from "./ChangedFilesTree";
import { useFileContextMenuHandler } from "../../fileContextMenu";
import {
  readResponseSubagents,
  useAssistantMessageText,
  useProject,
  useQuietThreadShell,
} from "../../state/entities";
import { MessageCopyButton } from "./MessageCopyButton";
import { AssistantCitationSource } from "./AssistantCitationSource";
import { resolveAssistantMessageCopyState } from "./MessagesTimeline.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import { useUiStateStore } from "~/uiStateStore";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { readThreadTurnItems } from "../../state/entities";
import { useV2ItemSupport } from "../../state/v2ItemSupport";
import { TimelineRowCtx, TimelineRowActivityCtx, type TimelineRow } from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL, MessageAuthorHeading } from "./TimelineRowParts";
import { ProviderInstanceIcon, providerTextColor } from "./ProviderInstanceIcon";
import {
  type AssistantMetaRun,
  formatAssistantContextUsage,
  formatAssistantTurnDuration,
  formatAssistantTurnDurationMs,
  resolveAssistantTurnHeader,
} from "./assistantMessageMeta.logic";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { vcsEnvironment } from "../../state/vcs";

const NO_VCS_STATUS = Atom.make(AsyncResult.initial());

export function AssistantTimelineRow({
  row,
  showTurnHeader,
}: {
  row: Extract<TimelineRow, { kind: "message" }>;
  showTurnHeader: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  // The timeline holds a streaming message's row while only its text grows.
  const liveText = useAssistantMessageText(
    row.message.streaming ? ctx.threadRef : null,
    row.projectedItem?.item.id,
  );
  const text = liveText ?? row.message.text;
  const messageText =
    text && ctx.isBotMode
      ? stripBotFormFence(text, Boolean(row.message.streaming))
      : text || (row.message.streaming || row.suppressEmptyResponse ? "" : gt("(empty response)"));
  const runId = row.projectedItem?.item.runId ?? row.message.runId ?? null;

  return (
    <>
      <div className="relative min-w-0 px-1 py-0.5">
        <MessageAuthorHeading>Botvis</MessageAuthorHeading>
        {showTurnHeader ? <AssistantTurnHeader runId={runId} /> : null}
        <div data-thread-find-text="true">
          <AssistantCitationSource
            messageId={row.message.id}
            {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
            itemKey={row.id}
            request={ctx.citationRequest}
            listRef={ctx.listRef}
          >
            <AssistantMessageMarkdown
              text={messageText}
              renderInsights
              cwd={ctx.markdownCwd}
              agentDirectories={() =>
                ctx.threadRef && row.projectedItem
                  ? agentWorkingDirectories(readThreadTurnItems(ctx.threadRef), row.projectedItem)
                  : []
              }
              threadRef={ctx.threadRef ?? undefined}
              isStreaming={Boolean(row.message.streaming)}
              skills={ctx.skills}
              onUseArtifactTemplate={ctx.onUseArtifactTemplate}
              onRunShellCommand={ctx.onRunShellCommand}
              onImageExpand={ctx.onImageExpand}
            />
          </AssistantCitationSource>
        </div>
        {ctx.onOpenTurnDiff ? (
          <AssistantChangedFilesSection
            turnSummary={row.assistantTurnDiffSummary}
            routeThreadKey={ctx.routeThreadKey}
            resolvedTheme={ctx.resolvedTheme}
            onOpenTurnDiff={ctx.onOpenTurnDiff}
          />
        ) : null}
        {!row.showAssistantMeta && row.projectedItem?.item.status === "interrupted" ? (
          <div className="mt-1.5 flex">
            <AssistantStatusBadge status="interrupted" />
          </div>
        ) : null}
        {ctx.assistantMessageFooter?.messageId === row.message.id ? (
          <div className="mt-3">{ctx.assistantMessageFooter.content}</div>
        ) : null}
        {ctx.renderAssistantMessageFooter ? (
          <div className="mt-2 empty:hidden">
            {ctx.renderAssistantMessageFooter(
              row.message.id,
              row.projectedItem?.item.runId ?? row.message.runId ?? null,
            )}
          </div>
        ) : null}
        {row.showAssistantMeta ? (
          <AssistantMessageMeta
            className="mt-1.5"
            projectedItem={row.projectedItem}
            message={row.message}
            showCopyButton={row.showAssistantCopyButton}
            copyStreaming={row.assistantCopyStreaming}
          />
        ) : null}
      </div>
    </>
  );
}

/** Text an agent sent with `send_to_user`, shown as its own words. */
export function SentMessageTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "sent-message" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <MessageAuthorHeading>Botvis</MessageAuthorHeading>
      {/* Sent messages have no message id; citations name their turn item instead. */}
      <AssistantCitationSource
        messageId={MessageId.make(row.id)}
        {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
        itemKey={row.id}
        request={ctx.citationRequest}
        listRef={ctx.listRef}
      >
        <ChatMarkdown
          text={row.text}
          cwd={ctx.markdownCwd}
          threadRef={ctx.threadRef ?? undefined}
          lineBreaks
          skills={ctx.skills}
          headingLevelOffset={MESSAGE_HEADING_LEVEL}
          onUseArtifactTemplate={ctx.onUseArtifactTemplate}
          onRunShellCommand={ctx.onRunShellCommand}
          onImageExpand={ctx.onImageExpand}
        />
      </AssistantCitationSource>
    </div>
  );
}

function AssistantForkButton({
  projectedItem,
}: {
  readonly projectedItem: NonNullable<Extract<TimelineRow, { kind: "message" }>["projectedItem"]>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const support = useV2ItemSupport({
    environmentId: ctx.activeThreadEnvironmentId,
    sourceThreadId: projectedItem.sourceThreadId,
    sourceItemId: projectedItem.sourceItemId,
  });
  const canFork = canForkProjectedAssistantItem({
    projectedItem,
    capabilities: support.providerSession?.capabilities,
  });

  const onForkFromRun = ctx.onForkFromRun;
  if (!canFork || onForkFromRun === undefined || projectedItem.item.runId === null) return null;
  const runId = projectedItem.item.runId;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onForkFromRun({ sourceThreadId: projectedItem.sourceThreadId, runId }).finally(
                () => setBusy(false),
              );
            }}
            aria-label={gt("Fork from this response")}
          />
        }
      >
        <GitForkIcon className={cn("size-3", busy && "animate-pulse")} />
      </TooltipTrigger>
      <TooltipPopup side="top">
        <T>Fork from this response</T>
      </TooltipPopup>
    </Tooltip>
  );
}

export function AssistantMetaTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "assistant-meta" }>;
}) {
  return (
    <div className="px-1">
      <AssistantMessageMeta
        className="mt-0.5"
        projectedItem={row.projectedItem}
        message={row.message}
        showCopyButton={row.showAssistantCopyButton}
        copyStreaming={row.assistantCopyStreaming}
        alwaysVisible
      />
    </div>
  );
}

export function AssistantTurnHeader({
  runId,
  fallbackRun = null,
  className,
}: {
  readonly runId: RunId | null;
  readonly fallbackRun?:
    | Pick<AssistantMetaRun, "providerInstanceId" | "modelSelection">
    | null
    | undefined;
  readonly className?: string;
}) {
  const ctx = use(TimelineRowCtx);
  const run = runId ? (ctx.runs.find((candidate) => candidate.id === runId) ?? null) : null;
  const resolvedRun =
    run && run.providerInstanceId && run.modelSelection
      ? {
          providerInstanceId: run.providerInstanceId,
          modelSelection: run.modelSelection,
        }
      : (fallbackRun ?? null);
  const header = resolveAssistantTurnHeader({
    run: resolvedRun,
    providerInstanceEntries: ctx.providerInstanceEntries,
  });
  if (!header) return null;

  const modelParts = [header.modelLabel, header.effortLabel].filter((part): part is string =>
    Boolean(part),
  );
  const showProviderName =
    Boolean(header.providerLabel) &&
    (!header.modelLabel ||
      !header.modelLabel.toLowerCase().startsWith(header.providerLabel.toLowerCase()));

  return (
    <div
      data-assistant-turn-header="true"
      className={cn(
        "mb-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground",
        className,
      )}
    >
      {header.providerEntry ? (
        <ProviderInstanceIcon
          driverKind={header.providerEntry.driverKind}
          displayName={header.providerEntry.displayName}
          accentColor={header.providerEntry.accentColor}
          acpRegistryAgentId={header.providerEntry.acpRegistryAgentId}
          acpRegistryIconUrl={header.providerEntry.acpRegistryIconUrl}
          className="size-3.5 shrink-0"
          iconClassName={cn("size-3.5", providerTextColor(header.providerEntry.driverKind))}
        />
      ) : null}
      {showProviderName ? (
        <span className="font-medium text-foreground/85">{header.providerLabel}</span>
      ) : null}
      {showProviderName && modelParts.length > 0 ? (
        <span aria-hidden="true" className="text-muted-foreground/50">
          ·
        </span>
      ) : null}
      {modelParts.length > 0 ? (
        <span className="text-muted-foreground">{modelParts.join(" · ")}</span>
      ) : null}
      {header.accountLabel ? (
        <span
          data-assistant-turn-account="true"
          className="max-w-44 truncate rounded bg-muted/70 px-1.5 py-0.5 text-2xs leading-tight text-muted-foreground"
        >
          {header.accountLabel}
        </span>
      ) : null}
    </div>
  );
}

function AssistantMessageMeta({
  className,
  projectedItem,
  message,
  showCopyButton,
  copyStreaming,
  alwaysVisible = false,
}: {
  className?: string;
  projectedItem?: Extract<TimelineRow, { kind: "message" }>["projectedItem"];
  message: ChatMessage;
  showCopyButton: boolean;
  copyStreaming: boolean;
  alwaysVisible?: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const m = useMessages();
  const runId = projectedItem?.item.runId ?? message.runId ?? null;
  const run = runId ? (ctx.runs.find((candidate) => candidate.id === runId) ?? null) : null;
  const latestRun = ctx.runs.at(-1) ?? null;
  const isLatestRun = run !== null && latestRun !== null && run.id === latestRun.id;
  const finishedElapsedMs = runId ? ctx.finishedRunElapsedMs?.get(runId) : undefined;
  const durationText = !message.streaming
    ? (formatAssistantTurnDurationMs(finishedElapsedMs) ??
      formatAssistantTurnDuration({
        startedAt: run?.workStartedAt ?? run?.startedAt ?? run?.requestedAt ?? message.createdAt,
        completedAt: run?.completedAt ?? message.updatedAt,
      }))
    : null;
  const contextUsage =
    !message.streaming && isLatestRun ? formatAssistantContextUsage(ctx.contextWindow) : null;
  const isCompleted =
    !message.streaming && (!projectedItem || projectedItem.item.status === "completed");
  const showMetaAlways = alwaysVisible || !message.streaming;

  return (
    <div
      data-assistant-turn-footer="true"
      className={cn(
        "flex items-center justify-between gap-3 text-xs tabular-nums text-muted-foreground/85 transition-opacity duration-200",
        showMetaAlways
          ? "opacity-100"
          : "opacity-0 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/assistant:opacity-100",
        className,
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {projectedItem && projectedItem.item.status !== "completed" ? (
          <AssistantStatusBadge status={projectedItem.item.status} />
        ) : isCompleted ? (
          <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground/75" />
        ) : null}
        {durationText ? (
          <span data-assistant-turn-duration="true" className="text-muted-foreground">
            {durationText}
          </span>
        ) : null}
        {contextUsage ? (
          <>
            {durationText ? (
              <span aria-hidden="true" className="text-muted-foreground/50">
                ·
              </span>
            ) : null}
            <span data-assistant-turn-context="true" className="text-muted-foreground">
              {contextUsage.percentageText
                ? `${contextUsage.percentageText} · ${contextUsage.tokensText}`
                : contextUsage.tokensText}
            </span>
          </>
        ) : null}
        <AssistantCopyButton
          message={message}
          showCopyButton={showCopyButton}
          streaming={copyStreaming}
        />
        {!message.streaming && message.text.trim().length > 0 ? (
          <AssistantSaveToAssetsButton message={message} />
        ) : null}
        {projectedItem?.item.type === "assistant_message" ? (
          <AssistantForkButton projectedItem={projectedItem} />
        ) : null}
        {!message.streaming && projectedItem ? (
          <AssistantReplyButton message={message} itemId={projectedItem.sourceItemId} />
        ) : null}
      </div>
      {!message.streaming ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <p className="ms-auto shrink-0 text-muted-foreground/85 text-xs tabular-nums" />
            }
          >
            {formatDayAwareTimestamp(
              message.updatedAt,
              ctx.timestampFormat,
              undefined,
              undefined,
              m,
            )}
          </TooltipTrigger>
          <TooltipPopup>
            {formatChatTimestampTooltip(message.updatedAt, ctx.timestampFormat, m)}
          </TooltipPopup>
        </Tooltip>
      ) : null}
    </div>
  );
}

function AssistantSaveToAssetsButton({ message }: { message: ChatMessage }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const handleSave = () => {
    if (saving || !message.text.trim()) return;
    setSaving(true);
    const rawThreadId = ctx.threadRef?.threadId ? String(ctx.threadRef.threadId) : "";
    const conversationId = rawThreadId.startsWith("botvis:conv:")
      ? rawThreadId.slice("botvis:conv:".length)
      : null;
    void saveToBotvisAsset({
      environmentId: ctx.activeThreadEnvironmentId ?? ctx.threadRef?.environmentId ?? null,
      title: deriveMarkdownAssetTitle(message.text),
      kind: "markdown",
      contentText: message.text,
      conversationId,
      messageId: String(message.id),
      tags: ["chat-saved"],
    })
      .then((asset) => {
        setSaved(true);
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: gt("Saved to Assets"),
            description: asset.title,
          }),
        );
      })
      .catch((error) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Could not save to Assets"),
            description: error instanceof Error ? error.message : String(error),
          }),
        );
      })
      .finally(() => {
        setSaving(false);
      });
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={saving}
            onClick={handleSave}
            aria-label={saved ? gt("Saved to Assets") : gt("Save to Assets")}
          />
        }
      >
        {saved ? (
          <CheckIcon className="size-3 text-success" />
        ) : (
          <BookmarkPlusIcon className="size-3" />
        )}
      </TooltipTrigger>
      <TooltipPopup side="top">
        {saved ? <T>Saved to Assets</T> : <T>Save to Assets</T>}
      </TooltipPopup>
    </Tooltip>
  );
}

function AssistantReplyButton({ message, itemId }: { message: ChatMessage; itemId: TurnItemId }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { threadRef, onReplyToResponse } = ctx;
  if (!threadRef || !onReplyToResponse || !message.text.trim()) return null;

  const reply = () => {
    // The meta row can sit below trailing tool rows, so the message may be virtualized away.
    const source = [
      ...document.querySelectorAll<HTMLElement>("[data-assistant-citation-source]"),
    ].find(
      (element) =>
        element.dataset.assistantCitationSource === message.id &&
        element.dataset.assistantCitationThread === threadRef.threadId &&
        element.dataset.assistantCitationEnvironment === threadRef.environmentId,
    );
    const opening = captureAssistantMessageOpening(source ?? null, message.text);
    if (!opening) return;
    onReplyToResponse(
      responseContextRecord({
        citation: { version: 1, ...threadRef, messageId: message.id, ...opening },
        itemId,
        subagents: readResponseSubagents(threadRef, itemId),
      }),
    );
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            onClick={reply}
            aria-label={gt("Reply to this response")}
          />
        }
      >
        <ReplyIcon className="size-3" />
      </TooltipTrigger>
      <TooltipPopup side="top">
        <T>Reply to this response</T>
      </TooltipPopup>
    </Tooltip>
  );
}

function AssistantStatusBadge({ status }: { status: string }) {
  return (
    <span className="rounded-full border border-border/70 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
      {status}
    </span>
  );
}

function AssistantCopyButton({
  message,
  showCopyButton,
  streaming,
}: {
  message: ChatMessage;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const assistantCopyState = resolveAssistantMessageCopyState({
    text: message.text ?? null,
    showCopyButton,
    streaming,
  });

  if (!assistantCopyState.visible) {
    return null;
  }

  return <MessageCopyButton text={assistantCopyState.text ?? ""} variant="ghost" />;
}

export function ProposedPlanTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "proposed-plan" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <ProposedPlanCard
        planMarkdown={row.proposedPlan.planMarkdown}
        environmentId={ctx.activeThreadEnvironmentId}
        threadRef={ctx.threadRef ?? undefined}
        cwd={ctx.markdownCwd}
        workspaceRoot={ctx.workspaceRoot}
        findActive={ctx.findActive}
      />
    </div>
  );
}

export function HtmlRenderTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "html-render" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const { onAppFullscreenChange } = ctx;
  const onFullscreenChange = (fullscreen: boolean) => onAppFullscreenChange(row.id, fullscreen);

  if (ctx.renderHtmlRender) {
    return <div className="min-w-0 px-1">{ctx.renderHtmlRender(row)}</div>;
  }
  return (
    <div className="min-w-0 px-1">
      <HtmlRenderFrame
        key={row.htmlRender.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        htmlRender={row.htmlRender}
        threadRef={ctx.threadRef ?? undefined}
        onFullscreenChange={onFullscreenChange}
      />
    </div>
  );
}

export function McpAppTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "mcp-app" }> }) {
  const ctx = use(TimelineRowCtx);
  const { awaitingUser } = use(TimelineRowActivityCtx);

  return (
    <div className="min-w-0 px-1">
      <McpAppFrame
        key={row.mcpApp.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={row.sourceThreadId}
        conversationThreadId={ctx.threadRef?.threadId ?? row.sourceThreadId}
        itemId={row.itemId}
        revision={row.revision}
        app={row.mcpApp}
        onSendMessage={ctx.onSendAppMessage}
        awaitingUser={awaitingUser}
        onFullscreenChange={(fullscreen) => ctx.onAppFullscreenChange(row.id, fullscreen)}
      />
    </div>
  );
}

/** Subscribes directly to the UI state store for expand/collapse state,
 *  so toggling re-renders only this component — not the entire list. */
const AssistantChangedFilesSection = memo(function AssistantChangedFilesSection({
  turnSummary,
  routeThreadKey,
  resolvedTheme,
  onOpenTurnDiff,
}: {
  turnSummary: TurnDiffSummary | undefined;
  routeThreadKey: string;
  resolvedTheme: "light" | "dark";
  displayThreadKey?: string;
  onOpenTurnDiff: (runId: RunId, filePath?: string) => void;
}) {
  if (!turnSummary) return null;
  const checkpointFiles = turnSummary.files;
  if (checkpointFiles.length === 0) return null;

  return (
    <AssistantChangedFilesSectionInner
      turnSummary={turnSummary}
      checkpointFiles={checkpointFiles}
      routeThreadKey={routeThreadKey}
      resolvedTheme={resolvedTheme}
      onOpenTurnDiff={onOpenTurnDiff}
    />
  );
});

function AssistantChangedFilesSectionInner({
  turnSummary,
  checkpointFiles,
  routeThreadKey,
  resolvedTheme,
  onOpenTurnDiff,
}: {
  turnSummary: TurnDiffSummary;
  checkpointFiles: TurnDiffSummary["files"];
  routeThreadKey: string;
  resolvedTheme: "light" | "dark";
  displayThreadKey?: string;
  onOpenTurnDiff: (runId: RunId, filePath?: string) => void;
}) {
  const ctx = use(TimelineRowCtx);
  const persistedExpanded = useUiStateStore(
    (store) => store.threadChangedFilesExpandedById[routeThreadKey]?.[turnSummary.runId],
  );
  const setExpanded = useUiStateStore((store) => store.setThreadChangedFilesExpanded);
  const allDirectoriesExpanded = persistedExpanded ?? false;

  const thread = useQuietThreadShell(ctx.threadRef);
  const activeProject = useProject(
    thread && thread.projectId
      ? { environmentId: thread.environmentId, projectId: thread.projectId }
      : null,
  );
  const onFileContextMenu = useFileContextMenuHandler(ctx.activeThreadEnvironmentId);
  const repositoryRoot = useAtomValue(
    ctx.workspaceRoot
      ? vcsEnvironment.status({
          environmentId: ctx.activeThreadEnvironmentId,
          input: { cwd: ctx.workspaceRoot },
        })
      : NO_VCS_STATUS,
    (status) => AsyncResult.getOrElse(status, () => null)?.workingTree.rootPath,
  );

  return (
    <ChangedFilesCard
      runId={turnSummary.runId}
      files={checkpointFiles}
      totals={checkpointFileTotals(turnSummary)}
      allDirectoriesExpanded={allDirectoriesExpanded}
      resolvedTheme={resolvedTheme}
      onToggleAllDirectories={() =>
        setExpanded(routeThreadKey, turnSummary.runId, !allDirectoriesExpanded)
      }
      onOpenTurnDiff={onOpenTurnDiff}
      onFileContextMenu={(filePath, event) =>
        onFileContextMenu(
          {
            environmentId: ctx.activeThreadEnvironmentId,
            filePath,
            workspaceRoot: ctx.workspaceRoot,
            repositoryRoot:
              repositoryRoot ??
              (thread?.worktreePath == null
                ? activeProject?.repositoryIdentity?.rootPath
                : undefined),
          },
          event,
        )
      }
    />
  );
}
