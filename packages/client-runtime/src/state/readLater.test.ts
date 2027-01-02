import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  clipSearchMatchSnippet,
  createReadLaterStore,
  createReadLaterSync,
  extractLatestReplyFromTurnItems,
  extractReplyByMessageIdFromTurnItems,
  hasNewerReplyThanBookmark,
  normalizeReplyExcerptText,
  parseReadLaterDocument,
  READ_LATER_MAX_RECENTLY_VIEWED,
} from "./readLater.ts";

describe("readLater", () => {
  it("preserves newer-reply unread isolation through save -> new reply -> open old -> markDone -> undo -> view latest", () => {
    let clock = 1_700_000_000_000;
    const savedDocs: unknown[] = [];
    const store = createReadLaterStore({
      now: () => DateTime.formatIso(DateTime.makeUnsafe((clock += 1000))),
      save: (doc) => savedDocs.push(doc),
    });

    const bookmark = store.saveForLater({
      threadKey: "env:t1",
      environmentId: "env",
      threadId: "t1",
      botId: "ops",
      botName: "内容运营",
      projectName: "Atlas",
      title: "音子 AI · 海外下载日报",
      messageId: "m1",
      replyAt: "2026-12-31T08:00:00.000Z",
      promptText: "昨晚的文件都下载完了吗？",
      replyText: "有 3 条下载失败，进度已保留。可以单独重试，不用重新下载全部文件。",
    });
    expect(store.getSnapshot().bookmarks).toHaveLength(1);
    expect(savedDocs.length).toBeGreaterThan(0);

    // Newer reply arrives in the same thread.
    const newer = {
      messageId: "m2",
      replyAt: "2026-12-31T08:05:00.000Z",
      replyText: "日区的 3 条素材已全部补齐。",
    };
    expect(hasNewerReplyThanBookmark(bookmark, newer)).toBe(true);
    expect(
      hasNewerReplyThanBookmark(bookmark, { messageId: "m1", replyAt: bookmark.replyAt }),
    ).toBe(false);

    // Open old reply from 稍后看 -> visit watermark must be suppressed.
    store.enterAnchoredSavedView(bookmark, true);
    expect(store.isVisitWatermarkSuppressed("env:t1")).toBe(true);

    // Click 看完了 on old reply -> bookmark removed, watermark stays suppressed because new reply is still unseen.
    const undo = store.markDone("env:t1", { hasNewerReply: true });
    expect(undo).not.toBeNull();
    expect(store.getSnapshot().bookmarks).toHaveLength(0);
    expect(store.isVisitWatermarkSuppressed("env:t1")).toBe(true);
    expect(store.getSnapshot().anchoredByThreadKey["env:t1"]?.heldAfterRemove).toBe(true);

    // Undo restores bookmark and keeps anchored view active.
    store.restoreBookmark(undo!);
    expect(store.getSnapshot().bookmarks).toHaveLength(1);
    expect(store.getSnapshot().bookmarks[0]?.messageId).toBe("m1");
    expect(store.getSnapshot().anchoredByThreadKey["env:t1"]?.heldAfterRemove).toBe(false);

    // Mark done again, then click 查看最新回复 -> watermark suppression clears.
    store.markDone("env:t1", { hasNewerReply: true });
    expect(store.isVisitWatermarkSuppressed("env:t1")).toBe(true);
    store.exitAnchoredSavedView("env:t1");
    expect(store.isVisitWatermarkSuppressed("env:t1")).toBe(false);
  });

  it("extracts latest and targeted assistant replies with preceding user prompts", () => {
    const items = [
      { item: { type: "user_message", messageId: "u1", text: "第一步怎么做？" } },
      {
        item: {
          type: "assistant_message",
          messageId: "a1",
          runId: "r1",
          text: "可以**单独重试**，不用重下。",
          streaming: false,
          updatedAt: "2026-12-31T08:00:00.000Z",
        },
      },
      { item: { type: "user_message", messageId: "u2", text: "补齐了吗？" } },
      {
        item: {
          type: "assistant_message",
          messageId: "a2",
          runId: "r2",
          text: "正在检查…",
          streaming: true,
          updatedAt: "2026-12-31T08:05:00.000Z",
        },
      },
    ];

    expect(extractLatestReplyFromTurnItems(items)).toEqual({
      messageId: "a1",
      turnId: "r1",
      promptText: "第一步怎么做？",
      replyText: "可以单独重试，不用重下。",
      replyAt: "2026-12-31T08:00:00.000Z",
    });

    expect(extractReplyByMessageIdFromTurnItems(items, "a1")?.promptText).toBe("第一步怎么做？");
    expect(extractReplyByMessageIdFromTurnItems(items, "missing")).toBeNull();
  });

  it("shifts search match snippets around mid-reply matches in Chinese and English", () => {
    const zh = clipSearchMatchSnippet(
      "其余一百二十五条素材都已经按照地区和日期全部归档完毕。失败的只有三条，可以单独重试，不用重新下载全部文件。",
      "重试",
      60,
    );
    expect(zh).not.toBeNull();
    expect(zh?.match).toBe("重试");
    expect(zh?.prefixEllipsis).toBe(false);
    expect(zh?.before).toContain("失败的只有三条");

    const en = clipSearchMatchSnippet(
      "Everything in the primary archive finished syncing cleanly earlier today before the final pass decided to retry the remaining files.",
      "retry",
      50,
    );
    expect(en).not.toBeNull();
    expect(en?.match).toBe("retry");
    expect(en?.prefixEllipsis).toBe(true);
  });

  it("deduplicates and caps recently viewed entries and sanitizes malformed persisted data", () => {
    const notify = vi.fn();
    const store = createReadLaterStore({
      now: () => "2026-12-31T10:00:00.000Z",
    });
    store.subscribe(notify);

    for (let i = 0; i < READ_LATER_MAX_RECENTLY_VIEWED + 10; i += 1) {
      store.recordRecentlyViewed({
        threadKey: `env:t${i}`,
        environmentId: "env",
        threadId: `t${i}`,
        title: `Thread ${i}`,
        messageId: `m${i}`,
        replyText: `Reply ${i}`,
        viewedAt: DateTime.formatIso(DateTime.makeUnsafe(1_700_000_000_000 + i * 1000)),
      });
    }
    expect(store.getSnapshot().recentlyViewed).toHaveLength(READ_LATER_MAX_RECENTLY_VIEWED);
    expect(store.getSnapshot().recentlyViewed[0]?.threadId).toBe(
      `t${READ_LATER_MAX_RECENTLY_VIEWED + 9}`,
    );

    // Repeating the same top item should not notify subscribers.
    const callsBefore = notify.mock.calls.length;
    store.recordRecentlyViewed({
      threadKey: `env:t${READ_LATER_MAX_RECENTLY_VIEWED + 9}`,
      environmentId: "env",
      threadId: `t${READ_LATER_MAX_RECENTLY_VIEWED + 9}`,
      title: `Thread ${READ_LATER_MAX_RECENTLY_VIEWED + 9}`,
      messageId: `m${READ_LATER_MAX_RECENTLY_VIEWED + 9}`,
      replyText: `Reply ${READ_LATER_MAX_RECENTLY_VIEWED + 9}`,
    });
    expect(notify.mock.calls.length).toBe(callsBefore);

    const parsed = parseReadLaterDocument({
      version: 1,
      bookmarks: [{ broken: true }],
      recentlyViewed: [
        null,
        {
          threadKey: "ok:1",
          environmentId: "ok",
          threadId: "1",
          title: "T",
          viewedAt: "2026-12-31T00:00:00Z",
        },
      ],
    });
    expect(parsed.bookmarks).toEqual([]);
    expect(parsed.recentlyViewed).toHaveLength(1);
    expect(normalizeReplyExcerptText("```ts\nconst a = 1;\n```")).toBe("const a = 1;");
  });
});

it("keeps removals through offline hydration and allows undo on another device", () => {
  let doc = parseReadLaterDocument(null);
  const pc = createReadLaterStore({
    save: (next) => {
      doc = next;
    },
  });
  const phone = createReadLaterStore();
  const input = {
    threadKey: "env:t",
    environmentId: "env",
    threadId: "t",
    title: "Title",
    replyText: "reply",
  };
  pc.saveForLater(input);
  const stale = doc;
  phone.hydrate(stale);
  const undo = pc.markDone(input.threadKey)!;
  phone.hydrate(doc);
  phone.hydrate(stale);
  expect(phone.getSnapshot().bookmarks).toHaveLength(0);
  pc.restoreBookmark(undo);
  phone.hydrate(doc);
  expect(phone.getSnapshot().bookmarks).toHaveLength(1);
});

it("syncs only this environment's changes and retries offline views without echoing remote records", async () => {
  const store = createReadLaterStore();
  const input = {
    environmentId: "a",
    threadKey: "a:t",
    threadId: "t",
    title: "title",
    replyText: "text",
  };
  store.saveForLater({ ...input, environmentId: "b", threadKey: "b:t" });
  store.recordRecentlyViewed(input);
  const remote = createReadLaterStore().saveForLater({
    ...input,
    environmentId: "other",
    threadKey: "other:t",
  });
  const sent: string[][] = [];
  let online = false;
  const sync = createReadLaterSync(store, "a", async ({ since, changes }) => {
    if (!online) throw new Error("offline");
    sent.push(changes.map((change) => change.kind));
    return {
      revision: 1,
      changes:
        since === 0
          ? [
              {
                kind: "bookmark",
                threadId: "t",
                at: Date.parse(remote.savedAt),
                value: { ...remote },
              },
            ]
          : [],
    };
  });
  await sync.refresh();
  online = true;
  await sync.refresh();
  await sync.refresh();
  expect(sent).toEqual([[], ["view"], []]);
  expect(store.getSnapshot().bookmarksByThreadKey["a:t"]?.environmentId).toBe("a");
  expect(store.getSnapshot().bookmarksByThreadKey["b:t"]?.environmentId).toBe("b");
});
