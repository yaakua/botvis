import {
  clipSearchMatchSnippet,
  extractLatestReplyFromTurnItems,
  extractReplyByMessageIdFromTurnItems,
  hasNewerReplyThanBookmark,
  normalizeReplyExcerptText,
  type ExtractedReplyInfo,
} from "@t3tools/client-runtime/state/read-later";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  BookmarkIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CornerDownLeftIcon,
  EyeIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import {
  closeQuickPreview,
  getQuickPreviewState,
  stepQuickPreview,
  useQuickPreviewState,
  type QuickPreviewTarget,
} from "~/state/quickPreviewStore";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useReadLaterSnapshot, webReadLaterStore } from "~/state/readLaterStore";
import { useAtomCommand } from "~/state/use-atom-command";
import { cn } from "~/lib/utils";
import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { isEditableFocused } from "~/lib/editableFocus";

import { useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { formatLocalizedRelativeTime } from "../sorting.ts";
import { useSessionCenterState } from "./sessionCenterStore.ts";

function HighlightedText({ text, query }: { readonly text: string; readonly query: string }) {
  const term = query.trim();
  if (!term) return <>{text}</>;
  const clipped = clipSearchMatchSnippet(text, term, Math.max(text.length, 400));
  if (!clipped) return <>{text}</>;
  return (
    <>
      {clipped.prefixEllipsis ? "…" : ""}
      {clipped.before}
      <mark className="rounded-xs bg-amber-500/25 px-0.5 text-amber-900 dark:text-amber-200">
        {clipped.match}
      </mark>
      {clipped.after}
    </>
  );
}

function splitParagraphs(text: string): ReadonlyArray<string> {
  const parts = text
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : text.trim() ? [text.trim()] : [];
}

interface PreviewLoadedContent {
  readonly threadKey: string;
  readonly promptText: string | null;
  readonly replyText: string;
  readonly replyAt: string | null;
  readonly messageId: string | null;
  readonly turnId: string | null;
  readonly error: boolean;
}

export function SessionQuickPreviewPane({
  onOpenTarget,
  onRestoreFocusToRow,
}: {
  readonly onOpenTarget: (target: QuickPreviewTarget) => void;
  readonly onRestoreFocusToRow?: (itemId: string) => void;
}) {
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const api = useBotvisApi();
  const preview = useQuickPreviewState();
  const sessionCenter = useSessionCenterState();
  const readLater = useReadLaterSnapshot();
  const fetchTranscript = useAtomCommand(orchestrationEnvironment.threadTranscript, {
    reportFailure: false,
  });
  const isWideThreeColumn = useMediaQuery("(min-width: 1210px)");
  const isNarrowSheet = useMediaQuery("(max-width: 629px)");
  const paneRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [loaded, setLoaded] = useState<PreviewLoadedContent | null>(null);
  const [settledKey, setSettledKey] = useState<string | null>(null);
  const [liveLatestByKey, setLiveLatestByKey] = useState<Record<string, ExtractedReplyInfo>>({});

  const target = preview.target;
  const activeIndex = target
    ? preview.queue.findIndex((entry) => entry.itemId === target.itemId)
    : -1;
  const totalCount = preview.queue.length;
  const bookmark = target ? (readLater.bookmarksByThreadKey[target.threadKey] ?? null) : null;
  const viewingSavedBookmark = target?.savedBookmark ?? null;
  const targetThreadKey = target?.threadKey ?? null;
  const targetEnvironmentId = target?.environmentId ?? null;
  const targetThreadId = target?.threadId ?? null;
  const targetConversationId = target?.conversationId ?? null;
  const viewingSavedBookmarkId = viewingSavedBookmark?.id ?? null;

  const readPreviewContext = useEffectEvent(() => ({
    target,
    viewingSavedBookmark,
  }));

  // Read-only fetch of latest (or targeted) message text without calling visitThread or markBotRead.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads read-only transcript preview when user explicitly previews a session
  useEffect(() => {
    if (!targetThreadKey) return;
    const { target: currentTarget, viewingSavedBookmark: currentBookmark } = readPreviewContext();
    if (!currentTarget) return;
    let cancelled = false;
    const key = viewingSavedBookmarkId
      ? `${targetThreadKey}:saved:${viewingSavedBookmarkId}`
      : targetThreadKey;

    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }

    // Record active preview in "最近看过" (never triggered on hover).
    const cached = webReadLaterStore.getSnapshot().previewByThreadKey[targetThreadKey];
    if (targetEnvironmentId && targetThreadId) {
      webReadLaterStore.recordRecentlyViewed({
        threadKey: targetThreadKey,
        environmentId: targetEnvironmentId,
        threadId: targetThreadId,
        conversationId: targetConversationId,
        botId: currentTarget.botId,
        botName: currentTarget.botName,
        projectId: currentTarget.projectId,
        projectName: currentTarget.projectName,
        title: currentTarget.title,
        messageId: currentBookmark?.messageId ?? cached?.messageId ?? null,
        promptText: currentBookmark?.promptText ?? cached?.promptText ?? null,
        replyText:
          currentBookmark?.replyText ??
          cached?.replyText ??
          normalizeReplyExcerptText(currentTarget.subtitle ?? ""),
        replyAt:
          currentBookmark?.replyAt ?? cached?.replyAt ?? currentTarget.lastActivityAt ?? null,
      });
    }

    if (!targetEnvironmentId || (!targetThreadId && !targetConversationId)) {
      return;
    }

    const load = async () => {
      try {
        let extracted: ExtractedReplyInfo | null = null;
        let latestExtracted: ExtractedReplyInfo | null = null;
        if (targetEnvironmentId && targetThreadId) {
          const result = await fetchTranscript({
            environmentId: EnvironmentId.make(targetEnvironmentId),
            input: { threadId: ThreadId.make(targetThreadId) },
          });
          if (!cancelled && result._tag === "Success" && Array.isArray(result.value.items)) {
            latestExtracted = extractLatestReplyFromTurnItems(result.value.items, {
              includeStreaming: currentTarget.status === "running",
            });
            extracted = currentBookmark?.messageId
              ? (extractReplyByMessageIdFromTurnItems(
                  result.value.items,
                  currentBookmark.messageId,
                ) ?? latestExtracted)
              : latestExtracted;
          }
        }
        if (!extracted && targetConversationId) {
          const messages = await api.getConversationTimeline(targetConversationId);
          if (!cancelled && Array.isArray(messages)) {
            for (let i = messages.length - 1; i >= 0; i -= 1) {
              const msg = messages[i];
              if (!msg || (msg.senderType !== "bot" && msg.senderType !== "agent")) continue;
              const text = normalizeReplyExcerptText(msg.content ?? "");
              if (!text) continue;
              const prevUser = messages
                .slice(0, i)
                .reverse()
                .find(
                  (x) =>
                    x.senderType === "user" &&
                    typeof x.content === "string" &&
                    x.content.trim().length > 0,
                );
              extracted = {
                messageId: msg.id,
                turnId: null,
                promptText: prevUser
                  ? normalizeReplyExcerptText(prevUser.content ?? "", 400)
                  : null,
                replyText: text,
                replyAt: msg.createdAt ?? null,
              };
              latestExtracted = extracted;
              break;
            }
          }
        }
        if (cancelled) return;
        if (latestExtracted) {
          setLiveLatestByKey((prev) => ({
            ...prev,
            [targetThreadKey]: latestExtracted!,
          }));
          webReadLaterStore.cacheReplyPreview({
            threadKey: targetThreadKey,
            messageId: latestExtracted.messageId,
            turnId: latestExtracted.turnId,
            promptText: latestExtracted.promptText,
            replyText: latestExtracted.replyText,
            replyAt: latestExtracted.replyAt,
            updatedAt: new Date().toISOString(),
          });
          if (!currentBookmark && targetEnvironmentId && targetThreadId) {
            webReadLaterStore.recordRecentlyViewed({
              threadKey: targetThreadKey,
              environmentId: targetEnvironmentId,
              threadId: targetThreadId,
              conversationId: targetConversationId,
              botId: currentTarget.botId,
              botName: currentTarget.botName,
              projectId: currentTarget.projectId,
              projectName: currentTarget.projectName,
              title: currentTarget.title,
              messageId: latestExtracted.messageId,
              promptText: latestExtracted.promptText,
              replyText: latestExtracted.replyText,
              replyAt: latestExtracted.replyAt,
            });
          }
        }
        if (currentBookmark) {
          setLoaded({
            threadKey: key,
            promptText: currentBookmark.promptText,
            replyText: currentBookmark.replyText,
            replyAt: currentBookmark.replyAt,
            messageId: currentBookmark.messageId,
            turnId: currentBookmark.turnId,
            error: false,
          });
        } else if (extracted) {
          setLoaded({
            threadKey: key,
            promptText: extracted.promptText,
            replyText: extracted.replyText,
            replyAt: extracted.replyAt,
            messageId: extracted.messageId,
            turnId: extracted.turnId,
            error: false,
          });
        } else {
          setLoaded(null);
        }
      } catch {
        if (!cancelled) {
          setLoaded((prev) =>
            prev?.threadKey === key
              ? prev
              : {
                  threadKey: key,
                  promptText: currentBookmark?.promptText ?? null,
                  replyText:
                    currentBookmark?.replyText ??
                    normalizeReplyExcerptText(currentTarget.subtitle ?? ""),
                  replyAt: currentBookmark?.replyAt ?? currentTarget.lastActivityAt ?? null,
                  messageId: currentBookmark?.messageId ?? null,
                  turnId: currentBookmark?.turnId ?? null,
                  error: true,
                },
          );
        }
      } finally {
        if (!cancelled) {
          setSettledKey(key);
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [
    api,
    fetchTranscript,
    targetConversationId,
    targetEnvironmentId,
    targetThreadId,
    targetThreadKey,
    viewingSavedBookmarkId,
  ]);

  // Global keyboard controls while preview is open: Esc, ↑/↓, Space (close), Enter (open).
  // Use capture phase for Escape so preview dismisses before Session Center closes.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds preview navigation keyboard shortcuts while Quick Preview is open
  useEffect(() => {
    if (!target) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isCommandPaletteOpen()) return;
      if (document.querySelector('[role="dialog"][data-open], [role="alertdialog"][data-open]')) {
        return;
      }
      const el = event.target as HTMLElement | null;
      const inEditable = isEditableFocused(el);
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        const itemId = getQuickPreviewState().target?.itemId;
        closeQuickPreview();
        if (itemId) onRestoreFocusToRow?.(itemId);
        return;
      }
      if (inEditable) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const next = stepQuickPreview(event.key === "ArrowDown" ? 1 : -1);
        if (next) {
          const rowEl = document.querySelector<HTMLElement>(
            `[data-session-center-item="${CSS.escape(next.itemId)}"]`,
          );
          rowEl?.scrollIntoView({ block: "nearest" });
        }
        return;
      }
      const inButton = Boolean(el?.closest("button"));
      if (event.key === "Enter" && !inButton) {
        event.preventDefault();
        onOpenTarget(target);
        return;
      }
      if (
        event.key === " " &&
        !event.repeat &&
        (!inButton || el?.closest("[data-session-center-item]"))
      ) {
        event.preventDefault();
        const itemId = target.itemId;
        closeQuickPreview();
        onRestoreFocusToRow?.(itemId);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onOpenTarget, onRestoreFocusToRow, target]);

  const resolvedContent = useMemo(() => {
    if (!target) return null;
    const key = viewingSavedBookmark
      ? `${target.threadKey}:saved:${viewingSavedBookmark.id}`
      : target.threadKey;
    const isLoading =
      Boolean(target.environmentId && (target.threadId || target.conversationId)) &&
      settledKey !== key;
    if (viewingSavedBookmark) {
      return {
        promptText: viewingSavedBookmark.promptText,
        replyText: viewingSavedBookmark.replyText,
        replyAt: viewingSavedBookmark.replyAt,
        messageId: viewingSavedBookmark.messageId,
        turnId: viewingSavedBookmark.turnId,
        isLoading,
      };
    }
    const cached = readLater.previewByThreadKey[target.threadKey];
    if (loaded?.threadKey === key && loaded.replyText) {
      return {
        promptText: loaded.promptText,
        replyText: loaded.replyText,
        replyAt: loaded.replyAt,
        messageId: loaded.messageId,
        turnId: loaded.turnId,
        isLoading,
      };
    }
    if (cached?.replyText) {
      return {
        promptText: cached.promptText,
        replyText: cached.replyText,
        replyAt: cached.replyAt,
        messageId: cached.messageId,
        turnId: cached.turnId,
        isLoading,
      };
    }
    return {
      promptText: null,
      replyText: normalizeReplyExcerptText(target.subtitle ?? ""),
      replyAt: target.lastActivityAt ?? null,
      messageId: null,
      turnId: null,
      isLoading,
    };
  }, [loaded, readLater.previewByThreadKey, settledKey, target, viewingSavedBookmark]);

  if (!target || !resolvedContent) return null;

  const liveLatest = liveLatestByKey[target.threadKey] ?? null;
  const hasNewer = viewingSavedBookmark
    ? hasNewerReplyThanBookmark(viewingSavedBookmark, {
        messageId: liveLatest?.messageId,
        replyAt: liveLatest?.replyAt,
        lastCompletedAt: target.lastActivityAt,
      })
    : false;
  const statusBadge =
    viewingSavedBookmark && hasNewer
      ? {
          label: t("Earlier reply", "之前的回复"),
          className: "text-amber-700 dark:text-amber-300",
        }
      : target.status === "unread"
        ? {
            label: t("Kept unread", "保持未读"),
            className: "text-emerald-700 dark:text-emerald-300",
          }
        : target.status === "running"
          ? {
              label: t("Running", "运行中"),
              className: "text-sky-700 dark:text-sky-300",
            }
          : target.status === "attention"
            ? {
                label: t("Needs action", "待我处理"),
                className: "text-amber-700 dark:text-amber-300",
              }
            : {
                label: t("Read", "已读"),
                className: "text-muted-foreground",
              };

  const handleToggleSave = () => {
    if (bookmark) {
      const undo = webReadLaterStore.markDone(target.threadKey, { hasNewerReply: hasNewer });
      if (undo) {
        let undone = false;
        const toastId = toastManager.add({
          type: "success",
          title: t("Removed from Read Later", "已移出「稍后看」"),
          actionProps: {
            children: t("Undo", "撤销"),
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
    if (!resolvedContent.replyText || !target.environmentId || !target.threadId) return;
    webReadLaterStore.saveForLater({
      threadKey: target.threadKey,
      environmentId: target.environmentId,
      threadId: target.threadId,
      conversationId: target.conversationId,
      botId: target.botId,
      botName: target.botName,
      projectId: target.projectId,
      projectName: target.projectName,
      title: target.title,
      messageId: resolvedContent.messageId,
      turnId: resolvedContent.turnId,
      replyAt: resolvedContent.replyAt,
      promptText: resolvedContent.promptText,
      replyText: resolvedContent.replyText,
    });
    toastManager.add({
      type: "success",
      title:
        target.status === "unread"
          ? t("Saved for later (kept unread)", "已加入「稍后看」，仍为未读")
          : t("Saved for later", "已加入「稍后看」"),
    });
  };

  const ownerText = [target.botName, target.projectName].filter(Boolean).join(" · ");
  const timeText = resolvedContent.replyAt
    ? formatLocalizedRelativeTime(resolvedContent.replyAt, locale)
    : target.lastActivityAt
      ? formatLocalizedRelativeTime(target.lastActivityAt, locale)
      : "";
  const paragraphs = splitParagraphs(resolvedContent.replyText);

  const paneContent = (
    <aside
      ref={paneRef}
      role="region"
      tabIndex={-1}
      data-quick-preview-pane=""
      aria-label={t("Reply preview", "回复预览")}
      className={cn(
        "flex flex-col bg-sidebar/98 text-sidebar-foreground outline-none",
        isWideThreeColumn
          ? "h-dvh w-[clamp(354px,28vw,410px)] shrink-0 border-r border-sidebar-border"
          : isNarrowSheet
            ? "max-h-[78dvh] w-full rounded-t-2xl border border-b-0 border-border shadow-2xl"
            : "h-[min(560px,calc(100dvh-160px))] w-full max-w-[600px] rounded-2xl border border-border shadow-2xl",
      )}
    >
      {/* Header */}
      <div className="flex h-[var(--workspace-topbar-height,48px)] shrink-0 items-center gap-1.5 border-b border-sidebar-border/70 px-3.5">
        <EyeIcon className="size-4 shrink-0 text-primary" />
        <span className="text-[13px] font-semibold">{t("Preview", "预览")}</span>
        <span className={cn("text-[11.5px] font-medium", statusBadge.className)}>
          {statusBadge.label}
        </span>
        <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
          {activeIndex >= 0 && totalCount > 0 ? `${activeIndex + 1} / ${totalCount}` : ""}
        </span>
        <button
          type="button"
          aria-label={t("Previous session", "上一条")}
          disabled={activeIndex <= 0}
          onClick={() => stepQuickPreview(-1)}
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          <ChevronUpIcon className="size-4" />
        </button>
        <button
          type="button"
          aria-label={t("Next session", "下一条")}
          disabled={activeIndex < 0 || activeIndex >= totalCount - 1}
          onClick={() => stepQuickPreview(1)}
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          <ChevronDownIcon className="size-4" />
        </button>
        <button
          type="button"
          aria-label={t("Close preview", "关闭预览")}
          onClick={() => {
            const itemId = target.itemId;
            closeQuickPreview();
            onRestoreFocusToRow?.(itemId);
          }}
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground"
        >
          <XIcon className="size-4" />
        </button>
      </div>

      {/* Body */}
      <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <h2 className="text-[16px] leading-snug font-semibold text-foreground">
          <HighlightedText text={target.title} query={target.searchQuery ?? ""} />
        </h2>
        <p className="mt-1 text-[12px] text-muted-foreground">
          {[ownerText, timeText].filter(Boolean).join(" · ")}
        </p>

        {resolvedContent.promptText ? (
          <div className="mt-4 border-l-2 border-border-subtle pl-3 text-[13px] leading-relaxed text-muted-foreground">
            {resolvedContent.promptText}
          </div>
        ) : null}

        <div className="mt-4 space-y-3 text-[14px] leading-relaxed text-foreground">
          {paragraphs.length > 0 ? (
            (() => {
              const seen = new Map<string, number>();
              return paragraphs.map((paragraph) => {
                const count = (seen.get(paragraph) ?? 0) + 1;
                seen.set(paragraph, count);
                return (
                  <p
                    key={`${count}:${paragraph.slice(0, 48)}`}
                    className="whitespace-pre-wrap break-words"
                  >
                    <HighlightedText text={paragraph} query={target.searchQuery ?? ""} />
                  </p>
                );
              });
            })()
          ) : resolvedContent.isLoading ? (
            <p className="text-[13px] text-muted-foreground">
              {t("Loading latest reply...", "正在读取最新回复...")}
            </p>
          ) : (
            <p className="text-[13px] text-muted-foreground">
              {t("No AI reply yet.", "暂无 AI 回复。")}
            </p>
          )}
        </div>
      </div>

      {/* Actions */}
      <div className="flex shrink-0 items-center gap-2 border-t border-sidebar-border/70 px-4 py-3">
        <button
          type="button"
          data-testid="quick-preview-save-toggle"
          disabled={!bookmark && !resolvedContent.replyText}
          onClick={handleToggleSave}
          className={cn(
            "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-[12.5px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-45",
            bookmark
              ? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15"
              : "border-border bg-background/70 text-foreground hover:bg-sidebar-row-hover",
          )}
        >
          {bookmark ? <CheckIcon className="size-3.5" /> : <BookmarkIcon className="size-3.5" />}
          <span>{bookmark ? t("Done", "看完了") : t("Read later", "稍后看")}</span>
        </button>
        <button
          type="button"
          data-testid="quick-preview-open-session"
          onClick={() => onOpenTarget(target)}
          className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-3.5 text-[12.5px] font-semibold text-primary-foreground transition-opacity hover:opacity-90"
        >
          <span>{t("Open session", "打开会话")}</span>
          <CornerDownLeftIcon className="size-3.5" />
        </button>
      </div>

      {isWideThreeColumn ? (
        <div className="shrink-0 border-t border-sidebar-border/50 px-3 py-2 text-center text-[11px] text-muted-foreground">
          {t("Space close · ↑↓ switch · Enter open", "空格 收起　　↑ ↓ 切换　　↵ 打开")}
        </div>
      ) : null}
    </aside>
  );

  if (isWideThreeColumn && sessionCenter.open) {
    return paneContent;
  }

  return (
    <div
      className={cn(
        "fixed inset-0 z-[35] flex pointer-events-none",
        isNarrowSheet
          ? "items-end justify-center bg-black/50 p-2 pointer-events-auto"
          : "items-center justify-center p-4",
      )}
      style={
        !isNarrowSheet && sessionCenter.open
          ? { left: `${Math.min(sessionCenter.width + 64, 420)}px` }
          : undefined
      }
      onClick={(event) => {
        if (isNarrowSheet && event.target === event.currentTarget) {
          closeQuickPreview();
        }
      }}
    >
      <div className="pointer-events-auto w-full flex justify-center">{paneContent}</div>
    </div>
  );
}
