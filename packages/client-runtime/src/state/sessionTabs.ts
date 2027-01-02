import type { ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { scopedThreadKey } from "../environment/scoped.ts";

export type SessionTab = ScopedThreadRef & {
  readonly owner: string;
  readonly title: string;
} & (
    | {
        readonly kind: "project";
        readonly ownerProjectId?: ProjectId | null | undefined;
        readonly draftId: string | null;
      }
    | {
        readonly kind: "bot";
        readonly avatar?: string | null | undefined;
        readonly botId: string;
        readonly conversationId: string | null;
      }
  );

export function createSessionTabs() {
  let tabs: readonly SessionTab[] = [];
  let recent: string[] = [];
  const listeners = new Set<() => void>();
  function update(next: readonly SessionTab[]) {
    tabs = next;
    for (const notify of listeners) notify();
  }
  function removeWhere(matches: (tab: SessionTab) => boolean) {
    const kept = tabs.filter((tab) => !matches(tab));
    if (kept.length === tabs.length) return;
    const keys = new Set(kept.map(scopedThreadKey));
    recent = recent.filter((key) => keys.has(key));
    update(kept);
  }
  return {
    getSnapshot: () => tabs,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    visit(tab: SessionTab) {
      const key = scopedThreadKey(tab);
      recent = [key, ...recent.filter((item) => item !== key)];
      const previous = tabs.find((item) => scopedThreadKey(item) === key);
      if (!previous) return update([...tabs, tab]);
      if (
        previous.title === tab.title &&
        previous.owner === tab.owner &&
        (previous.kind === "project" && tab.kind === "project"
          ? previous.draftId === tab.draftId && previous.ownerProjectId === tab.ownerProjectId
          : previous.kind === "bot" &&
            tab.kind === "bot" &&
            previous.botId === tab.botId &&
            previous.avatar === tab.avatar &&
            previous.conversationId === tab.conversationId)
      )
        return;
      update(tabs.map((item) => (item === previous ? tab : item)));
    },
    promoteDraft(saved: SessionTab, draftId?: string) {
      const draft = tabs.find(
        (tab) =>
          tab.environmentId === saved.environmentId &&
          (saved.kind === "bot"
            ? tab.kind === "bot" && tab.botId === saved.botId && tab.conversationId === null
            : tab.kind === "project" && tab.draftId === draftId),
      );
      if (!draft || draft.threadId === saved.threadId) return;
      const key = scopedThreadKey(saved);
      recent = [...new Set(recent.map((item) => (item === scopedThreadKey(draft) ? key : item)))];
      update(
        tabs
          .filter((tab) => scopedThreadKey(tab) !== key)
          .map((tab) => (tab === draft ? saved : tab)),
      );
    },
    close(tab: SessionTab, current: SessionTab) {
      const key = scopedThreadKey(tab);
      removeWhere((item) => scopedThreadKey(item) === key);
      if (key !== scopedThreadKey(current)) return null;
      return tabs.find((item) => scopedThreadKey(item) === recent[0]) ?? null;
    },
    removeWhere,
  };
}

export const sessionTabs = createSessionTabs();
