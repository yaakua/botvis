import * as DateTime from "effect/DateTime";

// Shared state and domain helpers for "Read Later" (稍后看), "Recently Viewed" (最近看过),
// reply excerpt caching/clipping, and anchored saved-reply unread isolation across PC and mobile.

const READ_LATER_SCHEMA_VERSION = 1;
export const READ_LATER_MAX_RECENTLY_VIEWED = 120;
const READ_LATER_MAX_BOOKMARKS = 200;
const READ_LATER_MAX_REPLY_CHARS = 1200;
const READ_LATER_MAX_PROMPT_CHARS = 400;
const READ_LATER_TIMESTAMP_TOLERANCE_MS = 1000;

export interface SavedReplyBookmark {
  readonly id: string;
  readonly threadKey: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly conversationId: string | null;
  readonly botId: string | null;
  readonly botName: string | null;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly title: string;
  readonly messageId: string | null;
  readonly turnId: string | null;
  readonly replyAt: string | null;
  readonly promptText: string | null;
  readonly replyText: string;
  readonly savedAt: string;
}

export interface RecentlyViewedReply {
  readonly threadKey: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly conversationId: string | null;
  readonly botId: string | null;
  readonly botName: string | null;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly title: string;
  readonly messageId: string | null;
  readonly promptText: string | null;
  readonly replyText: string;
  readonly replyAt: string | null;
  readonly viewedAt: string;
}

export interface ReplyPreviewSnapshot {
  readonly threadKey: string;
  readonly messageId: string | null;
  readonly turnId: string | null;
  readonly promptText: string | null;
  readonly replyText: string;
  readonly replyAt: string | null;
  readonly updatedAt: string;
}

export interface AnchoredSavedReplyState {
  readonly threadKey: string;
  readonly bookmark: SavedReplyBookmark;
  readonly heldAfterRemove: boolean;
  readonly hasNewerReply: boolean;
}

export interface ReadLaterPersistedDocument {
  readonly version: typeof READ_LATER_SCHEMA_VERSION;
  readonly bookmarks: ReadonlyArray<SavedReplyBookmark>;
  readonly recentlyViewed: ReadonlyArray<RecentlyViewedReply>;
}

export interface ReadLaterSnapshot {
  readonly bookmarks: ReadonlyArray<SavedReplyBookmark>;
  readonly bookmarksByThreadKey: Readonly<Record<string, SavedReplyBookmark>>;
  readonly recentlyViewed: ReadonlyArray<RecentlyViewedReply>;
  readonly recentlyViewedByThreadKey: Readonly<Record<string, RecentlyViewedReply>>;
  readonly previewByThreadKey: Readonly<Record<string, ReplyPreviewSnapshot>>;
  readonly anchoredByThreadKey: Readonly<Record<string, AnchoredSavedReplyState>>;
}

export interface ReadLaterUndoToken {
  readonly bookmark: SavedReplyBookmark;
  readonly index: number;
  readonly wasAnchored: AnchoredSavedReplyState | null;
}

export interface SearchMatchSnippet {
  readonly prefixEllipsis: boolean;
  readonly before: string;
  readonly match: string;
  readonly after: string;
}

export interface ExtractedReplyInfo {
  readonly messageId: string;
  readonly turnId: string | null;
  readonly promptText: string | null;
  readonly replyText: string;
  readonly replyAt: string | null;
}

export interface SaveForLaterInput {
  readonly id?: string | undefined;
  readonly threadKey: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly conversationId?: string | null | undefined;
  readonly botId?: string | null | undefined;
  readonly botName?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly projectName?: string | null | undefined;
  readonly title: string;
  readonly messageId?: string | null | undefined;
  readonly turnId?: string | null | undefined;
  readonly replyAt?: string | null | undefined;
  readonly promptText?: string | null | undefined;
  readonly replyText: string;
  readonly savedAt?: string | undefined;
}

export interface RecordRecentlyViewedInput {
  readonly threadKey: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly conversationId?: string | null | undefined;
  readonly botId?: string | null | undefined;
  readonly botName?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly projectName?: string | null | undefined;
  readonly title: string;
  readonly messageId?: string | null | undefined;
  readonly promptText?: string | null | undefined;
  readonly replyText?: string | null | undefined;
  readonly replyAt?: string | null | undefined;
  readonly viewedAt?: string | undefined;
}

export interface TurnItemMessageLike {
  readonly type: string;
  readonly messageId?: string | undefined;
  readonly runId?: string | null | undefined;
  readonly text?: string | undefined;
  readonly textOmitted?: boolean | undefined;
  readonly streaming?: boolean | undefined;
  readonly updatedAt?: unknown;
  readonly createdAt?: unknown;
}

export interface ProjectedTurnItemLike {
  readonly item: TurnItemMessageLike;
}

export interface MessageLookupEntryLike {
  readonly id: string;
  readonly role?: string | undefined;
  readonly text?: string | undefined;
  readonly updatedAt?: unknown;
  readonly createdAt?: unknown;
}

function toIsoString(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString();
  }
  if (value && typeof value === "object") {
    // Handle Effect DateTime.Utc values without pulling Effect runtime into hot helpers.
    const maybeIso = value as { readonly epochMillis?: number; readonly toString?: () => string };
    if (typeof maybeIso.epochMillis === "number" && Number.isFinite(maybeIso.epochMillis)) {
      return DateTime.formatIso(DateTime.makeUnsafe(maybeIso.epochMillis));
    }
    if (typeof maybeIso.toString === "function") {
      const str = maybeIso.toString();
      if (str.startsWith("DateTime(")) {
        const inner = str.slice("DateTime(".length, -1);
        const ms = Date.parse(inner);
        if (Number.isFinite(ms)) return DateTime.formatIso(DateTime.makeUnsafe(ms));
      }
    }
  }
  return null;
}

function parseTimestampMs(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : Number.NaN;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeReplyExcerptText(
  raw: string | null | undefined,
  maxChars = READ_LATER_MAX_REPLY_CHARS,
): string {
  if (typeof raw !== "string") return "";
  let text = raw
    // Strip fenced code block markers while keeping their readable content inline.
    .replace(/```[^\n]*\n?/g, " ")
    .replace(/`([^`\n]+)`/g, "$1")
    // Convert markdown links [label](url) to label.
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    // Strip leading heading / quote / bullet noise.
    .replace(/^\s{0,3}(?:#{1,6}|>+)\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    // Strip emphasis markers.
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length > maxChars) {
    text = `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
  }
  return text;
}

function buildMessageTextMap(
  messages?: ReadonlyArray<MessageLookupEntryLike>,
): Map<string, MessageLookupEntryLike> | null {
  if (!messages || messages.length === 0) return null;
  const map = new Map<string, MessageLookupEntryLike>();
  for (const msg of messages) {
    if (msg && typeof msg.id === "string") {
      map.set(msg.id, msg);
    }
  }
  return map;
}

function resolveItemText(
  item: TurnItemMessageLike,
  messageMap: Map<string, MessageLookupEntryLike> | null,
): string {
  if (item.textOmitted && item.messageId && messageMap) {
    const lookedUp = messageMap.get(item.messageId);
    if (lookedUp?.text) return lookedUp.text;
  }
  if (typeof item.text === "string" && item.text.trim().length > 0) {
    return item.text;
  }
  if (item.messageId && messageMap) {
    return messageMap.get(item.messageId)?.text ?? "";
  }
  return "";
}

function resolvePrecedingPrompt(
  items: ReadonlyArray<ProjectedTurnItemLike>,
  assistantIndex: number,
  messageMap: Map<string, MessageLookupEntryLike> | null,
): string | null {
  for (let i = assistantIndex - 1; i >= 0; i -= 1) {
    const item = items[i]?.item;
    if (!item || item.type !== "user_message") continue;
    const text = normalizeReplyExcerptText(
      resolveItemText(item, messageMap),
      READ_LATER_MAX_PROMPT_CHARS,
    );
    if (text.length > 0) return text;
  }
  return null;
}

export function extractLatestReplyFromTurnItems(
  items: ReadonlyArray<ProjectedTurnItemLike>,
  options?: {
    readonly messages?: ReadonlyArray<MessageLookupEntryLike> | undefined;
    readonly includeStreaming?: boolean | undefined;
  },
): ExtractedReplyInfo | null {
  if (items.length === 0) return null;
  const messageMap = buildMessageTextMap(options?.messages);
  const includeStreaming = options?.includeStreaming === true;

  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]?.item;
    if (!item || item.type !== "assistant_message") continue;
    if (!includeStreaming && item.streaming === true) continue;
    const replyText = normalizeReplyExcerptText(
      resolveItemText(item, messageMap),
      READ_LATER_MAX_REPLY_CHARS,
    );
    if (!replyText) continue;
    const messageId = nonEmptyString(item.messageId);
    if (!messageId) continue;
    const msgEntry = messageMap?.get(messageId);
    const replyAt =
      toIsoString(item.updatedAt) ??
      toIsoString(item.createdAt) ??
      toIsoString(msgEntry?.updatedAt) ??
      toIsoString(msgEntry?.createdAt);
    return {
      messageId,
      turnId: nonEmptyString(item.runId),
      promptText: resolvePrecedingPrompt(items, i, messageMap),
      replyText,
      replyAt,
    };
  }
  return null;
}

export function extractReplyByMessageIdFromTurnItems(
  items: ReadonlyArray<ProjectedTurnItemLike>,
  messageId: string,
  options?: { readonly messages?: ReadonlyArray<MessageLookupEntryLike> | undefined },
): ExtractedReplyInfo | null {
  const target = messageId.trim();
  if (!target || items.length === 0) return null;
  const messageMap = buildMessageTextMap(options?.messages);

  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]?.item;
    if (!item || item.type !== "assistant_message" || item.messageId !== target) continue;
    const replyText = normalizeReplyExcerptText(
      resolveItemText(item, messageMap),
      READ_LATER_MAX_REPLY_CHARS,
    );
    if (!replyText) return null;
    const msgEntry = messageMap?.get(target);
    const replyAt =
      toIsoString(item.updatedAt) ??
      toIsoString(item.createdAt) ??
      toIsoString(msgEntry?.updatedAt) ??
      toIsoString(msgEntry?.createdAt);
    return {
      messageId: target,
      turnId: nonEmptyString(item.runId),
      promptText: resolvePrecedingPrompt(items, i, messageMap),
      replyText,
      replyAt,
    };
  }
  return null;
}

export function hasNewerReplyThanBookmark(
  bookmark: Pick<SavedReplyBookmark, "messageId" | "replyAt" | "savedAt">,
  latest:
    | {
        readonly messageId?: string | null | undefined;
        readonly replyAt?: string | null | undefined;
        readonly lastCompletedAt?: string | null | undefined;
      }
    | null
    | undefined,
): boolean {
  if (!latest) return false;
  const latestMessageId = nonEmptyString(latest.messageId);
  const savedMessageId = nonEmptyString(bookmark.messageId);
  if (latestMessageId && savedMessageId) {
    if (latestMessageId === savedMessageId) return false;
    const latestMs = parseTimestampMs(latest.replyAt ?? latest.lastCompletedAt);
    const savedMs = parseTimestampMs(bookmark.replyAt ?? bookmark.savedAt);
    if (!Number.isNaN(latestMs) && !Number.isNaN(savedMs)) {
      return latestMs >= savedMs;
    }
    return true;
  }
  const savedMs = parseTimestampMs(bookmark.replyAt ?? bookmark.savedAt);
  const latestReplyMs = parseTimestampMs(latest.replyAt);
  const latestCompletedMs = parseTimestampMs(latest.lastCompletedAt);
  const latestMs = Math.max(
    Number.isNaN(latestReplyMs) ? Number.NEGATIVE_INFINITY : latestReplyMs,
    Number.isNaN(latestCompletedMs) ? Number.NEGATIVE_INFINITY : latestCompletedMs,
  );
  if (!Number.isFinite(latestMs) || Number.isNaN(savedMs)) return false;
  return latestMs > savedMs + READ_LATER_TIMESTAMP_TOLERANCE_MS;
}

export function clipSearchMatchSnippet(
  text: string,
  query: string,
  maxChars = 120,
): SearchMatchSnippet | null {
  const plain = normalizeReplyExcerptText(text, READ_LATER_MAX_REPLY_CHARS);
  const term = query.trim();
  if (!plain || !term) return null;
  const index = plain.toLowerCase().indexOf(term.toLowerCase());
  if (index < 0) return null;

  let start = 0;
  let prefixEllipsis = false;
  if (index > 18) {
    const roughStart = Math.max(0, index - 16);
    const boundary = Math.max(
      plain.lastIndexOf("。", index - 1),
      plain.lastIndexOf("？", index - 1),
      plain.lastIndexOf("！", index - 1),
      plain.lastIndexOf(". ", index - 1),
      plain.lastIndexOf("? ", index - 1),
      plain.lastIndexOf("! ", index - 1),
    );
    if (boundary >= roughStart) {
      start =
        boundary +
        (plain[boundary] === "." || plain[boundary] === "?" || plain[boundary] === "!" ? 2 : 1);
      prefixEllipsis = false;
    } else {
      start = roughStart;
      prefixEllipsis = start > 0;
    }
  }
  const end = Math.min(plain.length, Math.max(index + term.length + 24, start + maxChars));
  const suffixEllipsis = end < plain.length;
  return {
    prefixEllipsis,
    before: plain.slice(start, index),
    match: plain.slice(index, index + term.length),
    after: `${plain.slice(index + term.length, end)}${suffixEllipsis ? "…" : ""}`,
  };
}

function sanitizeBookmark(raw: unknown): SavedReplyBookmark | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = nonEmptyString(obj.id);
  const threadKey = nonEmptyString(obj.threadKey);
  const environmentId = nonEmptyString(obj.environmentId);
  const threadId = nonEmptyString(obj.threadId);
  const title = nonEmptyString(obj.title);
  const replyText = normalizeReplyExcerptText(
    typeof obj.replyText === "string" ? obj.replyText : "",
    READ_LATER_MAX_REPLY_CHARS,
  );
  const savedAt = nonEmptyString(obj.savedAt);
  if (!id || !threadKey || !environmentId || !threadId || !title || !replyText || !savedAt) {
    return null;
  }
  return {
    id,
    threadKey,
    environmentId,
    threadId,
    conversationId: nonEmptyString(obj.conversationId),
    botId: nonEmptyString(obj.botId),
    botName: nonEmptyString(obj.botName),
    projectId: nonEmptyString(obj.projectId),
    projectName: nonEmptyString(obj.projectName),
    title,
    messageId: nonEmptyString(obj.messageId),
    turnId: nonEmptyString(obj.turnId),
    replyAt: nonEmptyString(obj.replyAt),
    promptText: nonEmptyString(obj.promptText)
      ? normalizeReplyExcerptText(String(obj.promptText), READ_LATER_MAX_PROMPT_CHARS)
      : null,
    replyText,
    savedAt,
  };
}

function sanitizeRecentlyViewed(raw: unknown): RecentlyViewedReply | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const threadKey = nonEmptyString(obj.threadKey);
  const environmentId = nonEmptyString(obj.environmentId);
  const threadId = nonEmptyString(obj.threadId);
  const title = nonEmptyString(obj.title);
  const viewedAt = nonEmptyString(obj.viewedAt);
  if (!threadKey || !environmentId || !threadId || !title || !viewedAt) return null;
  return {
    threadKey,
    environmentId,
    threadId,
    conversationId: nonEmptyString(obj.conversationId),
    botId: nonEmptyString(obj.botId),
    botName: nonEmptyString(obj.botName),
    projectId: nonEmptyString(obj.projectId),
    projectName: nonEmptyString(obj.projectName),
    title,
    messageId: nonEmptyString(obj.messageId),
    promptText: nonEmptyString(obj.promptText)
      ? normalizeReplyExcerptText(String(obj.promptText), READ_LATER_MAX_PROMPT_CHARS)
      : null,
    replyText: normalizeReplyExcerptText(
      typeof obj.replyText === "string" ? obj.replyText : "",
      READ_LATER_MAX_REPLY_CHARS,
    ),
    replyAt: nonEmptyString(obj.replyAt),
    viewedAt,
  };
}

export function parseReadLaterDocument(raw: unknown): ReadLaterPersistedDocument {
  if (!raw || typeof raw !== "object") {
    return { version: READ_LATER_SCHEMA_VERSION, bookmarks: [], recentlyViewed: [] };
  }
  const obj = raw as Record<string, unknown>;
  const bookmarks: SavedReplyBookmark[] = [];
  const seenBookmarks = new Set<string>();
  if (Array.isArray(obj.bookmarks)) {
    for (const item of obj.bookmarks) {
      const parsed = sanitizeBookmark(item);
      if (!parsed || seenBookmarks.has(parsed.threadKey)) continue;
      seenBookmarks.add(parsed.threadKey);
      bookmarks.push(parsed);
      if (bookmarks.length >= READ_LATER_MAX_BOOKMARKS) break;
    }
  }
  const recentlyViewed: RecentlyViewedReply[] = [];
  const seenViewed = new Set<string>();
  if (Array.isArray(obj.recentlyViewed)) {
    for (const item of obj.recentlyViewed) {
      const parsed = sanitizeRecentlyViewed(item);
      if (!parsed || seenViewed.has(parsed.threadKey)) continue;
      seenViewed.add(parsed.threadKey);
      recentlyViewed.push(parsed);
      if (recentlyViewed.length >= READ_LATER_MAX_RECENTLY_VIEWED) break;
    }
  }
  recentlyViewed.sort(
    (a, b) => (parseTimestampMs(b.viewedAt) || 0) - (parseTimestampMs(a.viewedAt) || 0),
  );
  return {
    version: READ_LATER_SCHEMA_VERSION,
    bookmarks,
    recentlyViewed,
  };
}

function indexBookmarks(
  bookmarks: ReadonlyArray<SavedReplyBookmark>,
): Record<string, SavedReplyBookmark> {
  const map: Record<string, SavedReplyBookmark> = {};
  for (const bookmark of bookmarks) {
    map[bookmark.threadKey] = bookmark;
  }
  return map;
}

function indexRecentlyViewed(
  recentlyViewed: ReadonlyArray<RecentlyViewedReply>,
): Record<string, RecentlyViewedReply> {
  const map: Record<string, RecentlyViewedReply> = {};
  for (const entry of recentlyViewed) {
    map[entry.threadKey] = entry;
  }
  return map;
}

function seedPreviewsFromDoc(
  doc: ReadLaterPersistedDocument,
): Record<string, ReplyPreviewSnapshot> {
  const previews: Record<string, ReplyPreviewSnapshot> = {};
  for (const entry of doc.recentlyViewed) {
    if (!entry.replyText) continue;
    previews[entry.threadKey] = {
      threadKey: entry.threadKey,
      messageId: entry.messageId,
      turnId: null,
      promptText: entry.promptText,
      replyText: entry.replyText,
      replyAt: entry.replyAt,
      updatedAt: entry.viewedAt,
    };
  }
  for (const bookmark of doc.bookmarks) {
    if (!previews[bookmark.threadKey]) {
      previews[bookmark.threadKey] = {
        threadKey: bookmark.threadKey,
        messageId: bookmark.messageId,
        turnId: bookmark.turnId,
        promptText: bookmark.promptText,
        replyText: bookmark.replyText,
        replyAt: bookmark.replyAt,
        updatedAt: bookmark.savedAt,
      };
    }
  }
  return previews;
}

export interface ReadLaterStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => ReadLaterSnapshot;
  readonly saveForLater: (input: SaveForLaterInput) => SavedReplyBookmark;
  readonly markDone: (
    threadKey: string,
    options?: { readonly hasNewerReply?: boolean | undefined },
  ) => ReadLaterUndoToken | null;
  readonly restoreBookmark: (token: ReadLaterUndoToken) => void;
  readonly recordRecentlyViewed: (input: RecordRecentlyViewedInput) => void;
  readonly cacheReplyPreview: (snapshot: ReplyPreviewSnapshot) => void;
  readonly enterAnchoredSavedView: (bookmark: SavedReplyBookmark, hasNewerReply: boolean) => void;
  readonly exitAnchoredSavedView: (threadKey: string) => void;
  readonly isVisitWatermarkSuppressed: (threadKey: string | null | undefined) => boolean;
  readonly hydrate: (doc: ReadLaterPersistedDocument) => void;
  readonly clearAll: () => void;
}

export function createReadLaterStore(options?: {
  readonly load?: (() => ReadLaterPersistedDocument | null) | undefined;
  readonly save?: ((doc: ReadLaterPersistedDocument) => void) | undefined;
  readonly now?: (() => string) | undefined;
}): ReadLaterStore {
  const nowIso = () => options?.now?.() ?? DateTime.formatIso(DateTime.nowUnsafe());
  const initialDoc = parseReadLaterDocument(options?.load?.() ?? null);

  let bookmarks: ReadonlyArray<SavedReplyBookmark> = initialDoc.bookmarks;
  let recentlyViewed: ReadonlyArray<RecentlyViewedReply> = initialDoc.recentlyViewed;
  let previewByThreadKey: Record<string, ReplyPreviewSnapshot> = seedPreviewsFromDoc(initialDoc);
  let anchoredByThreadKey: Record<string, AnchoredSavedReplyState> = {};

  let snapshot: ReadLaterSnapshot = {
    bookmarks,
    bookmarksByThreadKey: indexBookmarks(bookmarks),
    recentlyViewed,
    recentlyViewedByThreadKey: indexRecentlyViewed(recentlyViewed),
    previewByThreadKey: { ...previewByThreadKey },
    anchoredByThreadKey: { ...anchoredByThreadKey },
  };

  const listeners = new Set<() => void>();

  const emit = (persist: boolean) => {
    snapshot = {
      bookmarks,
      bookmarksByThreadKey: indexBookmarks(bookmarks),
      recentlyViewed,
      recentlyViewedByThreadKey: indexRecentlyViewed(recentlyViewed),
      previewByThreadKey: { ...previewByThreadKey },
      anchoredByThreadKey: { ...anchoredByThreadKey },
    };
    if (persist && options?.save) {
      options.save({
        version: READ_LATER_SCHEMA_VERSION,
        bookmarks,
        recentlyViewed,
      });
    }
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    saveForLater: (input) => {
      const savedAt = input.savedAt ?? nowIso();
      const replyText = normalizeReplyExcerptText(input.replyText, READ_LATER_MAX_REPLY_CHARS);
      const bookmark: SavedReplyBookmark = {
        id: input.id ?? `saved:${input.threadKey}:${input.messageId ?? savedAt}`,
        threadKey: input.threadKey,
        environmentId: input.environmentId,
        threadId: input.threadId,
        conversationId: input.conversationId ?? null,
        botId: input.botId ?? null,
        botName: input.botName ?? null,
        projectId: input.projectId ?? null,
        projectName: input.projectName ?? null,
        title: input.title,
        messageId: input.messageId ?? null,
        turnId: input.turnId ?? null,
        replyAt: input.replyAt ?? null,
        promptText: input.promptText
          ? normalizeReplyExcerptText(input.promptText, READ_LATER_MAX_PROMPT_CHARS)
          : null,
        replyText,
        savedAt,
      };
      bookmarks = [
        bookmark,
        ...bookmarks.filter((item) => item.threadKey !== input.threadKey),
      ].slice(0, READ_LATER_MAX_BOOKMARKS);
      if (replyText) {
        previewByThreadKey = {
          ...previewByThreadKey,
          [input.threadKey]: {
            threadKey: input.threadKey,
            messageId: bookmark.messageId,
            turnId: bookmark.turnId,
            promptText: bookmark.promptText,
            replyText,
            replyAt: bookmark.replyAt,
            updatedAt: savedAt,
          },
        };
      }
      emit(true);
      return bookmark;
    },
    markDone: (threadKey, markOptions) => {
      const index = bookmarks.findIndex((item) => item.threadKey === threadKey);
      if (index < 0) return null;
      const bookmark = bookmarks[index]!;
      const wasAnchored = anchoredByThreadKey[threadKey] ?? null;
      bookmarks = bookmarks.filter((item) => item.threadKey !== threadKey);

      const hasNewer = markOptions?.hasNewerReply ?? wasAnchored?.hasNewerReply ?? false;
      if (wasAnchored && hasNewer) {
        anchoredByThreadKey = {
          ...anchoredByThreadKey,
          [threadKey]: {
            threadKey,
            bookmark,
            heldAfterRemove: true,
            hasNewerReply: true,
          },
        };
      } else if (wasAnchored && !hasNewer) {
        const nextAnchored = { ...anchoredByThreadKey };
        delete nextAnchored[threadKey];
        anchoredByThreadKey = nextAnchored;
      }

      emit(true);
      return { bookmark, index, wasAnchored };
    },
    restoreBookmark: (token) => {
      const without = bookmarks.filter((item) => item.threadKey !== token.bookmark.threadKey);
      const insertAt = Math.max(0, Math.min(token.index, without.length));
      bookmarks = [...without.slice(0, insertAt), token.bookmark, ...without.slice(insertAt)].slice(
        0,
        READ_LATER_MAX_BOOKMARKS,
      );
      if (token.wasAnchored) {
        anchoredByThreadKey = {
          ...anchoredByThreadKey,
          [token.bookmark.threadKey]: {
            ...token.wasAnchored,
            bookmark: token.bookmark,
            heldAfterRemove: false,
          },
        };
      }
      emit(true);
    },
    recordRecentlyViewed: (input) => {
      const viewedAt = input.viewedAt ?? nowIso();
      const existing = snapshot.recentlyViewedByThreadKey[input.threadKey];
      const normalizedReply = normalizeReplyExcerptText(
        input.replyText ?? existing?.replyText ?? "",
        READ_LATER_MAX_REPLY_CHARS,
      );
      const normalizedPrompt = input.promptText
        ? normalizeReplyExcerptText(input.promptText, READ_LATER_MAX_PROMPT_CHARS)
        : (existing?.promptText ?? null);
      const nextMessageId = input.messageId ?? existing?.messageId ?? null;
      const nextReplyAt = input.replyAt ?? existing?.replyAt ?? null;
      // Avoid churn when the top item matches identically on repeated renders.
      if (
        recentlyViewed[0]?.threadKey === input.threadKey &&
        recentlyViewed[0]?.messageId === nextMessageId &&
        recentlyViewed[0]?.replyText === normalizedReply &&
        recentlyViewed[0]?.title === input.title
      ) {
        return;
      }
      const entry: RecentlyViewedReply = {
        threadKey: input.threadKey,
        environmentId: input.environmentId,
        threadId: input.threadId,
        conversationId: input.conversationId ?? existing?.conversationId ?? null,
        botId: input.botId ?? existing?.botId ?? null,
        botName: input.botName ?? existing?.botName ?? null,
        projectId: input.projectId ?? existing?.projectId ?? null,
        projectName: input.projectName ?? existing?.projectName ?? null,
        title: input.title,
        messageId: nextMessageId,
        promptText: normalizedPrompt,
        replyText: normalizedReply,
        replyAt: nextReplyAt,
        viewedAt,
      };
      recentlyViewed = [
        entry,
        ...recentlyViewed.filter((item) => item.threadKey !== input.threadKey),
      ].slice(0, READ_LATER_MAX_RECENTLY_VIEWED);
      if (normalizedReply) {
        previewByThreadKey = {
          ...previewByThreadKey,
          [input.threadKey]: {
            threadKey: input.threadKey,
            messageId: nextMessageId,
            turnId: previewByThreadKey[input.threadKey]?.turnId ?? null,
            promptText: normalizedPrompt,
            replyText: normalizedReply,
            replyAt: nextReplyAt,
            updatedAt: viewedAt,
          },
        };
      }
      emit(true);
    },
    cacheReplyPreview: (nextPreview) => {
      const replyText = normalizeReplyExcerptText(
        nextPreview.replyText,
        READ_LATER_MAX_REPLY_CHARS,
      );
      if (!replyText) return;
      const prev = previewByThreadKey[nextPreview.threadKey];
      if (
        prev &&
        prev.messageId === nextPreview.messageId &&
        prev.replyText === replyText &&
        prev.promptText === nextPreview.promptText
      ) {
        return;
      }
      previewByThreadKey = {
        ...previewByThreadKey,
        [nextPreview.threadKey]: {
          ...nextPreview,
          replyText,
        },
      };
      emit(false);
    },
    enterAnchoredSavedView: (bookmark, hasNewerReply) => {
      anchoredByThreadKey = {
        ...anchoredByThreadKey,
        [bookmark.threadKey]: {
          threadKey: bookmark.threadKey,
          bookmark,
          heldAfterRemove: false,
          hasNewerReply,
        },
      };
      emit(false);
    },
    exitAnchoredSavedView: (threadKey) => {
      if (!(threadKey in anchoredByThreadKey)) return;
      const next = { ...anchoredByThreadKey };
      delete next[threadKey];
      anchoredByThreadKey = next;
      emit(false);
    },
    isVisitWatermarkSuppressed: (threadKey) => {
      if (!threadKey) return false;
      const state = anchoredByThreadKey[threadKey];
      return state?.hasNewerReply === true;
    },
    hydrate: (doc) => {
      const parsed = parseReadLaterDocument(doc);
      // Merge persisted records underneath newer in-memory entries so live user actions win.
      const mergedBookmarks = [...bookmarks];
      const bookmarkKeys = new Set(mergedBookmarks.map((b) => b.threadKey));
      for (const item of parsed.bookmarks) {
        if (!bookmarkKeys.has(item.threadKey)) {
          mergedBookmarks.push(item);
          bookmarkKeys.add(item.threadKey);
        }
      }
      bookmarks = mergedBookmarks.slice(0, READ_LATER_MAX_BOOKMARKS);

      const mergedViewedMap = new Map<string, RecentlyViewedReply>();
      for (const item of parsed.recentlyViewed) {
        mergedViewedMap.set(item.threadKey, item);
      }
      for (const item of recentlyViewed) {
        const prev = mergedViewedMap.get(item.threadKey);
        if (
          !prev ||
          (parseTimestampMs(item.viewedAt) || 0) >= (parseTimestampMs(prev.viewedAt) || 0)
        ) {
          mergedViewedMap.set(item.threadKey, item);
        }
      }
      recentlyViewed = [...mergedViewedMap.values()]
        .sort((a, b) => (parseTimestampMs(b.viewedAt) || 0) - (parseTimestampMs(a.viewedAt) || 0))
        .slice(0, READ_LATER_MAX_RECENTLY_VIEWED);

      const seeded = seedPreviewsFromDoc({
        version: READ_LATER_SCHEMA_VERSION,
        bookmarks,
        recentlyViewed,
      });
      previewByThreadKey = { ...seeded, ...previewByThreadKey };
      emit(false);
    },
    clearAll: () => {
      bookmarks = [];
      recentlyViewed = [];
      previewByThreadKey = {};
      anchoredByThreadKey = {};
      emit(true);
    },
  };
}
