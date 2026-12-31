import { T, useGT, useLocale, useMessages } from "gt-react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  resolveThreadProviderStack,
  threadRuntimeCanArchive,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ContextMenuSource, ScopedThreadRef } from "@t3tools/contracts";
import type { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArchiveIcon, BookmarkIcon, EllipsisIcon, EyeIcon } from "lucide-react";
import {
  memo,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";

import { BreathingStatusDot } from "../components/BreathingStatusDot";
import { ProviderInstanceIcon } from "../components/chat/ProviderInstanceIcon";
import { makeWorkspaceFileDropHandlers } from "../components/chat/workspaceFileDrop";
import type { SidebarProviderEntry } from "../components/sidebar/SidebarThreadRow";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { useThreadHasUnsentDraft } from "../composerDraftStore";
import { useNowMinute } from "../hooks/useNowMinute";
import { shouldShowInstanceBadge } from "../providerInstances";
import {
  resolveSidebarThreadTitleStyle,
  resolveSidebarRowAccessibility,
} from "../components/Sidebar.logic";
import { classifySidebarThreadFilterState } from "../sidebarThreadsFilter/sidebarThreadFilter.logic";
import { contextMenuSourceOf } from "../contextMenuSource";
import { cn } from "../lib/utils";
import { observeVisibleAnimation } from "../lib/visibleAnimation";
import { ProductThreadRowAccessory } from "../product/ProductSlots";
import {
  SIDEBAR_LIST_ROW_INTRINSIC_SIZE,
  SIDEBAR_LIST_ROW_SPACING,
} from "../sidebarMetrics/sidebarMetrics";
import { toggleQuickPreview, useQuickPreviewState } from "../state/quickPreviewStore";
import { useSavedBookmark } from "../state/readLaterStore";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { relativeTimeElapsedMs } from "../timestampFormat";
import type { SidebarThreadSummary } from "../types";
import { useUiStateStore } from "../uiStateStore";
import {
  SIDEBAR_LIST_ROW,
  SIDEBAR_LIST_ROW_ACTIVE,
  SIDEBAR_LIST_ROW_REST,
  SIDEBAR_LIST_ROW_WAITING_ACTIVE,
  SIDEBAR_LIST_ROW_WAITING_HOVER,
  SIDEBAR_LIST_ROW_WAITING_REST,
  SidebarListRowEnd,
  sidebarListRowActionClassName,
  sidebarListRowExtraActionClassName,
  sidebarListRowFadingLabelClassName,
} from "./sidebarListRow";
import { SidebarThreadProjectIcons } from "./SidebarThreadProjectIcons";
import {
  resolveThreadStatusLabel,
  ThreadStatusLabel,
  type ThreadStatusLabelEntry,
} from "./ThreadStatusLabel";

function resolveStatusDotClass(statusKind: ThreadStatusLabelEntry["kind"]): string {
  switch (statusKind) {
    case "failed":
      return "bg-error";
    case "input":
      return "bg-indigo-500 dark:bg-indigo-400";
    case "request":
      return "bg-guest";
    case "approval":
    case "limited":
      return "bg-warning";
    case "preparing":
    case "working":
      return "bg-info";
    case "done":
      return "bg-success";
    case "waiting":
      return "bg-warning";
    case "draft":
      return "bg-muted-foreground/60";
  }
}

type SweepAction = "settle" | "unsettle" | "unsnooze";

/**
 * The props of upstream's `SidebarThreadRow` this row reads. Upstream's list
 * passes the same props to either row, so it stays the one list.
 */
export interface SidebarCompactThreadRowProps {
  readonly thread: SidebarThreadSummary;
  readonly variant?: "card" | "slim" | "folder" | "folder-multiline" | undefined;
  readonly navigationParent?: string | undefined;
  /** "unsnooze" marks a row in the Snoozed shelf. */
  readonly variantAction: SweepAction;
  readonly sortable?:
    | Pick<
        ReturnType<typeof useSortable>,
        "listeners" | "setNodeRef" | "transform" | "transition" | "isDragging"
      >
    | undefined;
  readonly sweepAction: SweepAction | null;
  readonly snoozeWakeLabelText: string | null;
  readonly isActive: boolean;
  /** The thread the route shows, open or not: its unsent message is the composer's. */
  readonly isRouteThread?: boolean | undefined;
  readonly jumpLabel: string | null;
  readonly project: EnvironmentProject | null;
  readonly projectDisplayName: string | null;
  readonly showProjectBadge?: boolean | undefined;
  readonly providerEntryByInstanceId?: ReadonlyMap<string, SidebarProviderEntry> | undefined;
  readonly onThreadClick: (event: ReactMouseEvent, threadRef: ScopedThreadRef) => void;
  readonly onThreadActivate: (threadRef: ScopedThreadRef) => void;
  readonly onStartRename: (threadRef: ScopedThreadRef, title: string) => void;
  readonly onRenameTitleChange: (title: string) => void;
  readonly onCommitRename: (
    threadRef: ScopedThreadRef,
    title: string,
    originalTitle: string,
  ) => void;
  readonly onCancelRename: () => void;
  readonly isRenaming: boolean;
  readonly renamingTitle: string;
  /** Upstream's thread actions menu, the same one right-click opens. */
  readonly onContextMenu: (
    threadRef: ScopedThreadRef,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
  readonly onArchive?: ((threadRef: ScopedThreadRef) => void) | undefined;
  readonly onFileDropThreads?: ((threadRef: ScopedThreadRef, files: File[]) => void) | undefined;
  /** Upstream's route reveal: until the open thread's row mounts, its project scope may widen. */
  readonly revealRef?: ((row: HTMLElement, threadKey: string) => void) | undefined;
}

const MENU_CLOSING_KEYS = new Set(["Escape", "Enter", " ", "Tab"]);

/**
 * Upstream's compact relative time ("3h", "now"), in the UI locale. It
 * subscribes to the minute tick itself, so it advances inside the memoized rows.
 */
export function CompactRelativeTime(props: { readonly timestamp: string }) {
  const gt = useGT();
  const locale = useLocale();
  const nowMinute = useNowMinute();
  const elapsedMs = relativeTimeElapsedMs(props.timestamp, Date.parse(`${nowMinute}:00.000Z`));
  if (elapsedMs === null) return "";
  if (elapsedMs < 60_000) return gt("now", { $context: "compact relative time of a sidebar row" });
  const [value, unit] =
    elapsedMs < 3_600_000
      ? [elapsedMs / 60_000, "minute"]
      : elapsedMs < 86_400_000
        ? [elapsedMs / 3_600_000, "hour"]
        : [elapsedMs / 86_400_000, "day"];
  return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "narrow" }).format(
    Math.floor(value),
  );
}

function CompactSidebarProviderStack(props: {
  readonly thread: SidebarThreadSummary;
  readonly providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry> | undefined;
}) {
  if (!props.providerEntryByInstanceId || props.providerEntryByInstanceId.size === 0) return null;
  const stack = resolveThreadProviderStack(props.thread);
  const currentInstanceId = stack[stack.length - 1];
  if (!currentInstanceId) return null;
  const currentEntry = props.providerEntryByInstanceId.get(currentInstanceId) ?? null;
  if (currentEntry === null) return null;
  const showInstanceBadge = shouldShowInstanceBadge(
    currentEntry,
    props.providerEntryByInstanceId.values(),
  );
  const current = (
    <ProviderInstanceIcon
      driverKind={currentEntry.driverKind}
      displayName={currentEntry.displayName}
      accentColor={currentEntry.accentColor}
      acpRegistryAgentId={currentEntry.acpRegistryAgentId}
      acpRegistryIconUrl={currentEntry.acpRegistryIconUrl}
      showBadge={showInstanceBadge}
      size="compact"
      iconClassName="opacity-75"
    />
  );
  if (stack.length === 1) {
    return (
      <span
        aria-hidden
        data-testid="sidebar-row-provider-icon"
        className="inline-flex shrink-0 items-center"
      >
        {current}
      </span>
    );
  }
  return (
    <span
      aria-hidden
      data-testid="sidebar-row-provider-icon"
      className="inline-flex shrink-0 items-center gap-1"
    >
      {stack.slice(0, -1).map((instanceId) => {
        const entry = props.providerEntryByInstanceId?.get(instanceId);
        if (entry === undefined) return null;
        return (
          <ProviderInstanceIcon
            key={instanceId}
            driverKind={entry.driverKind}
            displayName={entry.displayName}
            acpRegistryAgentId={entry.acpRegistryAgentId}
            acpRegistryIconUrl={entry.acpRegistryIconUrl}
            iconClassName="size-3 opacity-35 grayscale"
          />
        );
      })}
      <span className="relative z-10 inline-flex items-center">{current}</span>
    </span>
  );
}

/** One-line sidebar thread row: project icon, status, title, and time (or "…" actions on hover/focus). */
export const SidebarCompactThreadRow = memo(function SidebarCompactThreadRow(
  props: SidebarCompactThreadRowProps,
) {
  const {
    thread,
    isRenaming,
    renamingTitle,
    sortable,
    onCancelRename,
    onCommitRename,
    onContextMenu,
    onArchive,
    onFileDropThreads,
    onRenameTitleChange,
    onStartRename,
    onThreadActivate,
    onThreadClick,
  } = props;
  const gt = useGT();
  const m = useMessages();
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const threadKey = scopedThreadKey(threadRef);
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[threadKey]);
  const isSelected = useThreadSelectionStore((state) => state.selectedThreadKeys.has(threadKey));
  const filterState = classifySidebarThreadFilterState(thread, localLastVisitedAt);
  const { status: threadStatus, isUnread } = filterState;
  const hasUnsentDraft = useThreadHasUnsentDraft(threadRef) && !props.isRouteThread;
  const statusLabel = resolveThreadStatusLabel({
    status: threadStatus,
    isUnread,
    isWoke: false,
    hasUnsentDraft,
  });
  const titleStyle = resolveSidebarThreadTitleStyle({
    status: threadStatus,
    isUnread,
    isWoke: false,
    isActive: props.isActive,
    isSelected,
  });
  const accessibility = resolveSidebarRowAccessibility({
    title: thread.title,
    statusLabel: statusLabel ? m(statusLabel.label) : null,
    projectDisplayName: props.projectDisplayName,
    isActive: props.isActive,
  });

  // Upstream's menu is a native (or DOM fallback) menu that reports no close,
  // so the row stays highlighted until the next pointer press or a key that
  // closes a menu. Arrow keys move through the web fallback menu and keep it.
  const [menuOpen, setMenuOpen] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps menuOpen in sync with window pointerdown/keydown dismissal for the native/DOM fallback menu.
  useEffect(() => {
    if (!menuOpen) return;
    const close = () => setMenuOpen(false);
    const closeOnKey = (event: KeyboardEvent) => {
      if (MENU_CLOSING_KEYS.has(event.key)) close();
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", closeOnKey, true);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", closeOnKey, true);
    };
  }, [menuOpen]);
  const openMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    setMenuOpen(true);
    onContextMenu(threadRef, { x: rect.left, y: rect.bottom + 4 }, contextMenuSourceOf(event));
  };
  const savedBookmark = useSavedBookmark(threadKey);
  const quickPreview = useQuickPreviewState();
  const isPeeked = quickPreview.target?.threadKey === threadKey;
  const openRowQuickPreview = () => {
    const status = filterState.isAwaitingAction
      ? "attention"
      : filterState.isRunning
        ? "running"
        : filterState.isUnread
          ? "unread"
          : "idle";
    toggleQuickPreview({
      itemId: `thread:${threadKey}`,
      threadKey,
      environmentId: String(thread.environmentId),
      threadId: String(thread.id),
      conversationId: null,
      title: thread.title,
      botId: null,
      botName: null,
      projectId: String(thread.projectId),
      projectName: props.projectDisplayName,
      status,
      subtitle: savedBookmark?.replyText ?? null,
      lastActivityAt: thread.latestUserMessageAt ?? thread.updatedAt,
      savedBookmark,
    });
  };
  const canQuickArchive =
    onArchive !== undefined &&
    !isRenaming &&
    !filterState.isRunning &&
    threadRuntimeCanArchive(thread.runtime);
  const handleArchiveClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    onArchive?.(threadRef);
  };

  const renameCommittedRef = useRef(false);
  const renameInputRef = (el: HTMLInputElement | null) => {
    if (el) renameCommittedRef.current = false;
  };
  const handleRenameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      renameCommittedRef.current = true;
      onCommitRename(threadRef, renamingTitle, thread.title);
    } else if (event.key === "Escape") {
      event.preventDefault();
      renameCommittedRef.current = true;
      onCancelRename();
    }
  };

  const [isFileDragOver, setIsFileDragOver] = useState(false);
  const fileDropHandlers = onFileDropThreads
    ? makeWorkspaceFileDropHandlers({
        setDragActive: setIsFileDragOver,
        addFiles: (files) => onFileDropThreads(threadRef, files),
        addFolders: () => {},
      })
    : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clears drag-over state when window dragend fires outside the row.
  useEffect(() => {
    if (!isFileDragOver) return;
    const clearFileDrag = () => setIsFileDragOver(false);
    window.addEventListener("dragend", clearFileDrag);
    return () => window.removeEventListener("dragend", clearFileDrag);
  }, [isFileDragOver]);

  const { revealRef } = props;
  const rootRef = (row: HTMLElement | null) => {
    if (row !== null) revealRef?.(row, threadKey);
    sortable?.setNodeRef(row);
  };
  const sortableRootProps = sortable
    ? {
        style: {
          transform: CSS.Translate.toString(sortable.transform),
          transition: sortable.transition,
          // Same sentinel as upstream's row: projected peers scale to zero.
          visibility:
            !sortable.isDragging && sortable.transform?.scaleY === 0
              ? ("hidden" as const)
              : undefined,
        },
        ...sortable.listeners,
      }
    : {};
  const isSnoozedRow = props.variantAction === "unsnooze" && props.snoozeWakeLabelText !== null;
  const isWaiting = threadStatus === "waiting";
  const inFolder = props.variant === "folder" || props.variant === "folder-multiline";
  const showProjectBadge =
    props.showProjectBadge === true && !inFolder && Boolean(props.projectDisplayName);
  const providerIcon = (
    <CompactSidebarProviderStack
      thread={thread}
      providerEntryByInstanceId={props.providerEntryByInstanceId}
    />
  );

  const rowMainContent = (
    <>
      {statusLabel ? (
        statusLabel.kind === "preparing" || statusLabel.kind === "working" ? (
          <BreathingStatusDot
            as="i"
            className="size-1.5"
            dotClassName="bg-info"
            haloClassName="bg-info/45"
            dotTestId="sidebar-row-status-dot"
          />
        ) : (
          <i
            aria-hidden
            data-testid="sidebar-row-status-dot"
            className={cn(
              "block size-1.5 shrink-0 rounded-full",
              resolveStatusDotClass(statusLabel.kind),
            )}
          />
        )
      ) : null}
      <ThreadStatusLabel status={statusLabel} className="hidden @[230px]:inline" />
      {isRenaming ? (
        <input
          ref={renameInputRef}
          autoFocus
          value={renamingTitle}
          aria-label={gt("Thread title")}
          onChange={(event) => onRenameTitleChange(event.target.value)}
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={handleRenameKeyDown}
          onBlur={() => {
            if (!renameCommittedRef.current) {
              onCommitRename(threadRef, renamingTitle, thread.title);
            }
          }}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          className={cn(
            "min-w-0 flex-1 rounded-sm border border-input bg-card px-1 text-card-foreground outline-none focus:border-foreground",
            inFolder ? "text-xs" : "text-sm",
          )}
        />
      ) : (
        <span
          ref={titleStyle.pulse ? observeVisibleAnimation : undefined}
          data-visible-animation={titleStyle.pulse ? "" : undefined}
          aria-hidden
          className={cn(
            "min-w-0 flex-1 truncate text-sm",
            titleStyle.fontWeightClassName,
            titleStyle.colorClassName,
            titleStyle.pulse && "motion-safe:animate-status-breathe",
            inFolder && "text-xs",
          )}
        >
          {thread.title}
        </span>
      )}
      {savedBookmark && !isRenaming ? (
        <BookmarkIcon
          aria-label={gt("Saved for later")}
          className="size-3 shrink-0 fill-primary/20 text-primary"
        />
      ) : null}
      {!showProjectBadge && !isRenaming ? providerIcon : null}
      <SidebarListRowEnd
        pinned={menuOpen || isPeeked}
        labelClassName={inFolder ? "text-2xs" : undefined}
        secondaryAction={
          <span className="inline-flex items-center gap-0.5">
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    data-thread-selection-safe
                    data-testid="sidebar-row-preview-button"
                    aria-label={gt("Quick preview thread")}
                    aria-pressed={isPeeked}
                    className={cn(
                      sidebarListRowExtraActionClassName(menuOpen || isPeeked),
                      "[&>svg]:size-3.5",
                      isPeeked && "text-primary opacity-100",
                    )}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      openRowQuickPreview();
                    }}
                  />
                }
              >
                <EyeIcon />
              </TooltipTrigger>
              <TooltipPopup side="top">
                <T>Quick preview</T>
              </TooltipPopup>
            </Tooltip>
            {canQuickArchive ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      data-thread-selection-safe
                      data-testid="sidebar-row-archive-button"
                      aria-label={gt("Archive thread")}
                      className={cn(
                        sidebarListRowExtraActionClassName(menuOpen),
                        "[&>svg]:size-3.5",
                      )}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={handleArchiveClick}
                    />
                  }
                >
                  <ArchiveIcon />
                </TooltipTrigger>
                <TooltipPopup side="top">
                  <T>Archive</T>
                </TooltipPopup>
              </Tooltip>
            ) : null}
          </span>
        }
        action={
          <button
            type="button"
            data-thread-selection-safe
            aria-label={gt("Thread actions for {title}", { title: thread.title })}
            className={sidebarListRowActionClassName(menuOpen)}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={openMenu}
          >
            <EllipsisIcon />
          </button>
        }
      >
        {props.jumpLabel ? (
          // Held jump keys name the shortcut where the time is, in the time's style.
          <span data-fading-label className={sidebarListRowFadingLabelClassName(menuOpen)}>
            {props.jumpLabel}
          </span>
        ) : isSnoozedRow ? (
          <span
            data-fading-label
            className={cn("text-info-foreground", sidebarListRowFadingLabelClassName(menuOpen))}
          >
            {props.snoozeWakeLabelText}
          </span>
        ) : (
          <ProductThreadRowAccessory
            environmentId={thread.environmentId}
            threadId={thread.id}
            fallback={
              <span data-fading-label className={sidebarListRowFadingLabelClassName(menuOpen)}>
                <CompactRelativeTime timestamp={thread.latestUserMessageAt ?? thread.updatedAt} />
              </span>
            }
          />
        )}
      </SidebarListRowEnd>
    </>
  );

  return (
    <li
      ref={rootRef}
      data-thread-item={threadKey}
      {...sortableRootProps}
      {...(fileDropHandlers ?? {})}
      className={cn(
        "list-none [content-visibility:auto]",
        showProjectBadge
          ? "[contain-intrinsic-size:auto_--spacing(13)]"
          : SIDEBAR_LIST_ROW_INTRINSIC_SIZE,
        inFolder ? "pb-0.5" : SIDEBAR_LIST_ROW_SPACING,
        sortable?.isDragging && "relative z-20",
      )}
    >
      <div
        role="button"
        tabIndex={0}
        data-sidebar-parent={props.navigationParent}
        aria-label={accessibility.label}
        aria-current={accessibility.current}
        aria-busy={thread.titleRegeneration != null || undefined}
        data-testid="sidebar-row-compact"
        className={cn(
          SIDEBAR_LIST_ROW,
          "@container",
          inFolder && "h-7.5 ps-6 pe-2 text-xs",
          showProjectBadge && "h-auto items-start py-1.5",
          props.isActive
            ? isWaiting
              ? SIDEBAR_LIST_ROW_WAITING_ACTIVE
              : SIDEBAR_LIST_ROW_ACTIVE
            : isSelected || props.sweepAction !== null
              ? "bg-sidebar-row-selected text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/80"
              : menuOpen || isFileDragOver
                ? isWaiting
                  ? SIDEBAR_LIST_ROW_WAITING_HOVER
                  : "bg-sidebar-row-hover text-sidebar-foreground"
                : isWaiting
                  ? SIDEBAR_LIST_ROW_WAITING_REST
                  : SIDEBAR_LIST_ROW_REST,
          isFileDragOver && "ring-1 ring-inset ring-primary/70",
          sortable?.isDragging &&
            "bg-sidebar bg-linear-to-b from-sidebar-row-active to-sidebar-row-active opacity-100 shadow-lg",
        )}
        onClick={(event) => onThreadClick(event, threadRef)}
        onDoubleClick={(event) => {
          if (isRenaming || event.metaKey || event.ctrlKey || event.shiftKey) return;
          if (event.altKey) return;
          if ((event.target as HTMLElement).closest("button, a, input")) return;
          event.preventDefault();
          onStartRename(threadRef, thread.title);
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === " " && !event.repeat) {
            event.preventDefault();
            openRowQuickPreview();
            return;
          }
          if (event.key !== "Enter") return;
          event.preventDefault();
          onThreadActivate(threadRef);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          onContextMenu(
            threadRef,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
      >
        {showProjectBadge ? (
          <>
            <span className="mt-0.5 flex shrink-0 items-center">
              <SidebarThreadProjectIcons thread={thread} project={props.project} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex min-w-0 items-center gap-1.5">{rowMainContent}</span>
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  data-testid="sidebar-row-project-badge"
                  className="inline-flex max-w-full min-w-0 items-center truncate rounded border border-sidebar-border/80 bg-sidebar-row-hover/65 px-1.5 py-px text-3xs leading-tight text-sidebar-muted-foreground"
                >
                  {props.projectDisplayName}
                </span>
                <span className="ml-auto flex shrink-0 items-center">{providerIcon}</span>
              </span>
            </span>
          </>
        ) : (
          <>
            <SidebarThreadProjectIcons
              thread={thread}
              project={props.project}
              iconClassName={inFolder ? "size-3.5" : undefined}
            />
            {rowMainContent}
          </>
        )}
        {thread.titleRegeneration != null ? (
          <span role="status" className="sr-only">
            <T>Regenerating title</T>
          </span>
        ) : null}
      </div>
    </li>
  );
});
