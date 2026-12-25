import { describe, expect, it, vi } from "vite-plus/test";

import {
  resolveChatToolsMenuShortcut,
  resolveProjectToolsTriggerIndicator,
  type ChatToolsMenuGroup,
} from "./ChatComposerToolsMenu.logic";

const DummyIcon = () => null;

describe("ChatComposerToolsMenu.logic", () => {
  const groups: ReadonlyArray<ChatToolsMenuGroup> = [
    {
      id: "current",
      label: "Current chat",
      items: [
        {
          id: "files",
          label: "Files",
          icon: DummyIcon,
          shortcut: "F",
          onSelect: vi.fn(),
        },
        {
          id: "diff",
          label: "Diff",
          icon: DummyIcon,
          shortcut: "D",
          disabled: true,
          disabledReason: "Available for Git repositories.",
          onSelect: vi.fn(),
        },
      ],
    },
    {
      id: "workflows",
      label: "Tools & workflows",
      items: [
        {
          id: "fleet",
          label: "Fleet Board",
          icon: DummyIcon,
          shortcut: "Alt+S",
          onSelect: vi.fn(),
        },
        {
          id: "side-chat",
          label: "Side chat",
          icon: DummyIcon,
          shortcut: "S",
          onSelect: vi.fn(),
        },
      ],
    },
  ];

  it("matches single-letter shortcuts case-insensitively", () => {
    expect(resolveChatToolsMenuShortcut(groups, "f")?.id).toBe("files");
    expect(resolveChatToolsMenuShortcut(groups, "F")?.id).toBe("files");
    expect(resolveChatToolsMenuShortcut(groups, "s")?.id).toBe("side-chat");
  });

  it("skips disabled items and ignores multi-key chords", () => {
    expect(resolveChatToolsMenuShortcut(groups, "d")).toBeNull();
    expect(resolveChatToolsMenuShortcut(groups, "Alt+S")).toBeNull();
    expect(resolveChatToolsMenuShortcut(groups, "")).toBeNull();
    expect(resolveChatToolsMenuShortcut(groups, "z")).toBeNull();
  });

  it("returns quiet trigger indicators only for urgent or active Fleet phases", () => {
    expect(resolveProjectToolsTriggerIndicator(undefined)).toBeNull();
    expect(
      resolveProjectToolsTriggerIndicator({ phase: "complete", blocked: 0, working: 0 }),
    ).toBeNull();
    expect(
      resolveProjectToolsTriggerIndicator({ phase: "blocked", blocked: 2, working: 0 }),
    ).toEqual({ tone: "destructive", count: 2 });
    expect(
      resolveProjectToolsTriggerIndicator({ phase: "blocked", blocked: 0, working: 0 }),
    ).toEqual({ tone: "destructive", count: null });
    expect(
      resolveProjectToolsTriggerIndicator({ phase: "waiting", blocked: 0, working: 0 }),
    ).toEqual({ tone: "warning" });
    expect(
      resolveProjectToolsTriggerIndicator({ phase: "working", blocked: 0, working: 3 }),
    ).toEqual({ tone: "running" });
  });
});
