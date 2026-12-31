import {
  extractLatestReplyFromTurnItems,
  hasNewerReplyThanBookmark,
  type MessageLookupEntryLike,
  type ProjectedTurnItemLike,
} from "@t3tools/client-runtime/state/read-later";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowDownIcon, BookmarkIcon, CheckIcon, CircleDotIcon, Loader2Icon } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import {
  getSidebarViewUnreadCounts,
  subscribeSidebarViewUnreadCounts,
} from "~/sidebarViewMode/sidebarViewMode";
import { closeQuickPreview } from "~/state/quickPreviewStore";
import { useAnchoredSavedView, useSavedBookmark, webReadLaterStore } from "~/state/readLaterStore";
import { requestOpenSessionCenterFilter } from "~/state/sessionCenterBridge";
import { requestLocateThreadMessage } from "./threadMessageLocate";

export interface SessionChatBottomBarProps {
  readonly threadRef: ScopedThreadRef;
  readonly threadKey: string;
  readonly title: string;
  readonly conversationId?: string | null | undefined;
  readonly botId?: string | null | undefined;
  readonly botName?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly projectName?: string | null | undefined;
  readonly visibleTurnItems: ReadonlyArray<ProjectedTurnItemLike>;
  readonly messages?: ReadonlyArray<MessageLookupEntryLike> | undefined;
  readonly latestRunCompletedAt?: string | null | undefined;
  readonly onScrollToEnd: () => void;
}

export function getThreadLatestReplyInfo(
  visibleTurnItems: ReadonlyArray<ProjectedTurnItemLike>,
  messages?: ReadonlyArray<MessageLookupEntryLike> | undefined,
) {
  return extractLatestReplyFromTurnItems(visibleTurnItems, { messages });
}

export function useAutoRecordRecentlyViewed(props: {
  readonly enabled: boolean;
  readonly threadKey: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly conversationId?: string | null | undefined;
  readonly botId?: string | null | undefined;
  readonly botName?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly projectName?: string | null | undefined;
  readonly title: string;
  readonly latestReply: ReturnType<typeof getThreadLatestReplyInfo>;
}) {
  const lastRecordedRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- automatically records the latest settled AI reply in Recently Viewed
  useEffect(() => {
    if (!props.enabled || !props.latestReply) return;
    const signature = `${props.threadKey}:${props.latestReply.messageId}:${props.latestReply.replyText.length}`;
    if (lastRecordedRef.current === signature) return;
    lastRecordedRef.current = signature;
    webReadLaterStore.recordRecentlyViewed({
      threadKey: props.threadKey,
      environmentId: props.environmentId,
      threadId: props.threadId,
      conversationId: props.conversationId ?? null,
      botId: props.botId ?? null,
      botName: props.botName ?? null,
      projectId: props.projectId ?? null,
      projectName: props.projectName ?? null,
      title: props.title,
      messageId: props.latestReply.messageId,
      promptText: props.latestReply.promptText,
      replyText: props.latestReply.replyText,
      replyAt: props.latestReply.replyAt,
    });
  }, [
    props.botId,
    props.botName,
    props.conversationId,
    props.enabled,
    props.environmentId,
    props.latestReply,
    props.projectId,
    props.projectName,
    props.threadId,
    props.threadKey,
    props.title,
  ]);
}

export function SavedReplyAnchorBanner({
  threadRef,
  threadKey,
  latestReply,
  latestRunCompletedAt,
  isUnread,
  onScrollToEnd,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly threadKey: string;
  readonly latestReply: ReturnType<typeof getThreadLatestReplyInfo>;
  readonly latestRunCompletedAt?: string | null | undefined;
  readonly isUnread: boolean;
  readonly onScrollToEnd: () => void;
}) {
  const gt = useGT();
  const bookmark = useSavedBookmark(threadKey);
  const anchoredView = useAnchoredSavedView(threadKey);

  const hasNewer = bookmark
    ? hasNewerReplyThanBookmark(bookmark, {
        messageId: latestReply?.messageId,
        replyAt: latestReply?.replyAt,
        lastCompletedAt: latestRunCompletedAt,
      })
    : false;

  if (anchoredView?.hasNewerReply) {
    return (
      <div className="mb-1.5 flex justify-center">
        <button
          type="button"
          data-testid="saved-reply-jump-latest"
          onClick={() => {
            webReadLaterStore.exitAnchoredSavedView(threadKey);
            onScrollToEnd();
          }}
          className={cn(
            "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium shadow-xs transition-colors",
            isUnread
              ? "border-success/40 bg-success/12 text-success-foreground hover:bg-success/20"
              : "border-border bg-card text-foreground hover:bg-muted",
          )}
        >
          <ArrowDownIcon className="size-3.5" />
          <span>{isUnread ? gt("New reply, jump to latest") : gt("Jump to latest reply")}</span>
        </button>
      </div>
    );
  }

  if (bookmark && hasNewer && bookmark.messageId) {
    return (
      <div className="mb-1.5 flex justify-center">
        <button
          type="button"
          data-testid="saved-reply-jump-bookmark"
          onClick={() => {
            webReadLaterStore.enterAnchoredSavedView(bookmark, true);
            requestLocateThreadMessage(threadRef, bookmark.messageId!);
          }}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-primary/35 bg-primary/10 px-3 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/18"
        >
          <BookmarkIcon className="size-3.5 fill-primary/20" />
          <span>{gt("Back to saved reply")}</span>
        </button>
      </div>
    );
  }

  return null;
}

export function SessionChatBottomBar(props: {
  readonly threadRef: ScopedThreadRef;
  readonly threadKey: string;
  readonly title: string;
  readonly conversationId?: string | null | undefined;
  readonly botId?: string | null | undefined;
  readonly botName?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly projectName?: string | null | undefined;
  readonly latestReply: ReturnType<typeof getThreadLatestReplyInfo>;
  readonly latestRunCompletedAt?: string | null | undefined;
}) {
  const gt = useGT();
  const bookmark = useSavedBookmark(props.threadKey);
  const anchoredView = useAnchoredSavedView(props.threadKey);
  const unreadCounts = useSyncExternalStore(
    subscribeSidebarViewUnreadCounts,
    getSidebarViewUnreadCounts,
    getSidebarViewUnreadCounts,
  );
  const totalUnread =
    unreadCounts.bots.unread + unreadCounts.projects.unread + unreadCounts.tasks.unread;
  const totalRunning =
    unreadCounts.bots.running + unreadCounts.projects.running + unreadCounts.tasks.running;

  const hasNewer = bookmark
    ? hasNewerReplyThanBookmark(bookmark, {
        messageId: props.latestReply?.messageId,
        replyAt: props.latestReply?.replyAt,
        lastCompletedAt: props.latestRunCompletedAt,
      })
    : false;

  const handleToggleSave = () => {
    if (bookmark && hasNewer && !anchoredView && bookmark.messageId) {
      webReadLaterStore.enterAnchoredSavedView(bookmark, true);
      requestLocateThreadMessage(props.threadRef, bookmark.messageId);
      return;
    }
    if (bookmark) {
      const undo = webReadLaterStore.markDone(props.threadKey, { hasNewerReply: hasNewer });
      if (undo) {
        let undone = false;
        const toastId = toastManager.add({
          type: "success",
          title: gt("Removed from Read Later"),
          actionProps: {
            children: gt("Undo"),
            onClick: () => {
              if (undone) return;
              undone = true;
              webReadLaterStore.restoreBookmark(undo);
              toastManager.close(toastId);
            },
          },
        });
      }
      return;
    }
    if (!props.latestReply) return;
    webReadLaterStore.saveForLater({
      threadKey: props.threadKey,
      environmentId: String(props.threadRef.environmentId),
      threadId: String(props.threadRef.threadId),
      conversationId: props.conversationId ?? null,
      botId: props.botId ?? null,
      botName: props.botName ?? null,
      projectId: props.projectId ?? null,
      projectName: props.projectName ?? null,
      title: props.title,
      messageId: props.latestReply.messageId,
      turnId: props.latestReply.turnId,
      replyAt: props.latestReply.replyAt,
      promptText: props.latestReply.promptText,
      replyText: props.latestReply.replyText,
    });
    toastManager.add({
      type: "success",
      title: gt("Saved for later"),
    });
  };

  return (
    <div
      data-testid="session-chat-bottom-bar"
      className="pointer-events-auto mt-1 flex h-8 items-center justify-between gap-2 px-1 text-xs"
    >
      <div className="flex items-center gap-1">
        <button
          type="button"
          data-testid="chat-bottom-unread-btn"
          onClick={() => {
            closeQuickPreview();
            requestOpenSessionCenterFilter("unread");
          }}
          className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-muted-foreground tabular-nums transition-colors hover:bg-muted/70 hover:text-foreground"
        >
          <CircleDotIcon className="size-3.5 text-success" />
          <span>{gt("Unread {count}", { count: totalUnread })}</span>
        </button>
        <button
          type="button"
          data-testid="chat-bottom-running-btn"
          onClick={() => {
            closeQuickPreview();
            requestOpenSessionCenterFilter("running");
          }}
          className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-muted-foreground tabular-nums transition-colors hover:bg-muted/70 hover:text-foreground"
        >
          <Loader2Icon
            className={cn("size-3.5 text-info", totalRunning > 0 && "motion-safe:animate-spin")}
          />
          <span>{gt("Running {count}", { count: totalRunning })}</span>
        </button>
      </div>
      <button
        type="button"
        data-testid="chat-bottom-read-later-btn"
        disabled={!bookmark && !props.latestReply}
        onClick={handleToggleSave}
        className={cn(
          "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 font-medium transition-colors disabled:pointer-events-none disabled:opacity-40",
          bookmark
            ? "text-primary hover:bg-primary/10"
            : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
        )}
      >
        {bookmark && hasNewer && !anchoredView ? (
          <>
            <BookmarkIcon className="size-3.5 fill-primary/20" />
            <span>{gt("Saved reply")}</span>
          </>
        ) : bookmark ? (
          <>
            <CheckIcon className="size-3.5" />
            <span>{gt("Done")}</span>
          </>
        ) : (
          <>
            <BookmarkIcon className="size-3.5" />
            <span>{gt("Read later")}</span>
          </>
        )}
      </button>
    </div>
  );
}
