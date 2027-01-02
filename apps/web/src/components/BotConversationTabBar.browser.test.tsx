import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { sessionTabs, type SessionTab } from "@t3tools/client-runtime/state/session-tabs";

import "../index.css";
import type { ComponentProps } from "react";
import { BotConversationTabBar, useSessionTabs } from "@botvis/web";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { dismissContextMenu } from "../contextMenuFallback";
import { render } from "../../test/render";

type TabConversation = ComponentProps<typeof BotConversationTabBar>["conversations"][number];

function makeConversation(id: string, title: string, updatedAt: string): TabConversation {
  return {
    id,
    botId: "bot-1",
    title,
    scope: "bot",
    projectId: null,
    createdAt: updatedAt,
    updatedAt,
  };
}

it("keeps all eligible tabs visible when width permits and auto-hides oldest read tabs only on overflow", async () => {
  const conversations = [
    makeConversation("conv-old", "Older read discussion", "2026-12-16T08:00:00.000Z"),
    makeConversation("conv-mid", "Recent read discussion", "2026-12-17T10:00:00.000Z"),
    makeConversation("conv-cos", "二、关于“直接把 COS 创建到缓存目录”", "2026-12-18T09:00:00.000Z"),
    makeConversation("conv-unread", "你先粗略地去测算一下成本和周期", "2026-12-18T11:00:00.000Z"),
  ];
  const statuses = new Map<string, "unread">([["conv-unread", "unread"]]);

  const baseProps = {
    conversations,
    hiddenConversations: [],
    selectedConversationId: "conv-cos",
    isDraftConversation: true,
    conversationStatusById: statuses,
    onSelectConversation: vi.fn(),
    onCloseConversation: vi.fn(),
    onOpenNewChat: vi.fn(),
    onCloseNewChat: vi.fn(),
  };

  await using screen = await render(
    <div style={{ width: "1100px", display: "flex" }}>
      <BotConversationTabBar {...baseProps} />
    </div>,
    // Pure tab strip layout test without route navigation.
    { router: false },
  );

  // Wide container fits all 4 conversations plus the active draft tab with no overflow menu.
  await expect.element(screen.getByRole("tab", { name: "Older read discussion" })).toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "Recent read discussion" })).toBeVisible();
  await expect
    .element(screen.getByRole("tab", { name: "二、关于“直接把 COS 创建到缓存目录”" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("tab", { name: /你先粗略地去测算一下成本和周期/ }))
    .toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "New Chat" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "All conversation tabs" }))
    .not.toBeInTheDocument();

  // Medium width cannot fit all 5 tabs: auto-hides the oldest read tabs while keeping priority tabs + the most recent read tab.
  await screen.rerender(
    <div style={{ width: "620px", display: "flex" }}>
      <BotConversationTabBar {...baseProps} />
    </div>,
  );

  await expect
    .element(screen.getByRole("tab", { name: /你先粗略地去测算一下成本和周期/ }))
    .toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "New Chat" })).toBeVisible();
  await expect
    .element(screen.getByRole("tab", { name: "二、关于“直接把 COS 创建到缓存目录”" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("tab", { name: "Older read discussion" }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("tab", { name: "Recent read discussion" }))
    .not.toBeInTheDocument();

  const menuButton = screen.getByRole("button", { name: "All conversation tabs" });
  await expect.element(menuButton).toBeVisible();
  await expect.element(menuButton).toHaveTextContent("2");
  await userEvent.click(menuButton);
  await expect.element(page.getByRole("button", { name: "Older read discussion" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Recent read discussion" })).toBeVisible();

  // Dropdown orders New Chat -> unread -> read, while the top tab strip keeps its original left-to-right order.
  const menuItemLabels = Array.from(
    document.querySelectorAll<HTMLElement>('[data-slot="popover-close"]'),
    (el) => el.textContent?.trim() ?? "",
  );
  expect(menuItemLabels).toEqual([
    "New Chat",
    "你先粗略地去测算一下成本和周期",
    "二、关于“直接把 COS 创建到缓存目录”",
    "Recent read discussion",
    "Older read discussion",
  ]);
  await userEvent.keyboard("{Escape}");

  // Narrower width auto-hides all read tabs while preserving the unread and active draft tabs.
  await screen.rerender(
    <div style={{ width: "460px", display: "flex" }}>
      <BotConversationTabBar {...baseProps} />
    </div>,
  );

  await expect
    .element(screen.getByRole("tab", { name: /你先粗略地去测算一下成本和周期/ }))
    .toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "New Chat" })).toBeVisible();
  await expect
    .element(screen.getByRole("tab", { name: "二、关于“直接把 COS 创建到缓存目录”" }))
    .not.toBeInTheDocument();
  await expect.element(menuButton).toHaveTextContent("3");

  // Widening back restores all auto-hidden tabs and drops the overflow menu.
  await screen.rerender(
    <div style={{ width: "1100px", display: "flex" }}>
      <BotConversationTabBar {...baseProps} />
    </div>,
  );

  await expect.element(screen.getByRole("tab", { name: "Older read discussion" })).toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "Recent read discussion" })).toBeVisible();
  await expect
    .element(screen.getByRole("tab", { name: "二、关于“直接把 COS 创建到缓存目录”" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "All conversation tabs" }))
    .not.toBeInTheDocument();

  // When all open tabs fit and only read/idle history exists, show the history trigger without a count badge.
  await screen.rerender(
    <div style={{ width: "1100px", display: "flex" }}>
      <BotConversationTabBar
        {...baseProps}
        hiddenConversations={[
          makeConversation("conv-history-1", "Read history 1", "2026-12-15T08:00:00.000Z"),
          makeConversation("conv-history-2", "Read history 2", "2026-12-15T09:00:00.000Z"),
        ]}
      />
    </div>,
  );

  const historyOnlyMenuButton = screen.getByRole("button", { name: "All conversation tabs" });
  await expect.element(historyOnlyMenuButton).toBeVisible();
  await expect.element(historyOnlyMenuButton).toHaveTextContent("");

  // When priority tabs themselves overflow the horizontal viewport, count the clipped/off-screen tabs.
  await screen.rerender(
    <div style={{ width: "460px", display: "flex" }}>
      <BotConversationTabBar
        {...baseProps}
        conversationStatusById={
          new Map<string, "unread">([
            ["conv-old", "unread"],
            ["conv-mid", "unread"],
            ["conv-cos", "unread"],
            ["conv-unread", "unread"],
          ])
        }
      />
    </div>,
  );

  await expect.element(historyOnlyMenuButton).toHaveTextContent("3");
});

it("opens a right-click context menu on tabs for closing left, right, other, and all tabs", async () => {
  using _menuCleanup = { [Symbol.dispose]: () => dismissContextMenu() };
  const onCloseConversations = vi.fn();
  const onOpenWindow = vi.fn();
  const conversations = [
    makeConversation("conv-1", "First chat", "2026-12-16T08:00:00.000Z"),
    makeConversation("conv-2", "Second chat", "2026-12-17T08:00:00.000Z"),
    makeConversation("conv-3", "Third chat", "2026-12-18T08:00:00.000Z"),
  ];

  await using screen = await render(
    <div style={{ width: "900px", display: "flex" }}>
      <BotConversationTabBar
        onOpenWindow={onOpenWindow}
        conversations={conversations}
        hiddenConversations={[]}
        selectedConversationId="conv-2"
        isDraftConversation={false}
        conversationStatusById={new Map()}
        onSelectConversation={vi.fn()}
        onCloseConversation={vi.fn()}
        onCloseConversations={onCloseConversations}
        onOpenNewChat={vi.fn()}
        onCloseNewChat={vi.fn()}
      />
    </div>,
    // Pure tab strip context menu test without route navigation.
    { router: false },
  );

  await userEvent.click(screen.getByRole("tab", { name: "Third chat" }), { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "Open in new window" }));
  expect(onOpenWindow).toHaveBeenCalledWith("conv-3");
  expect(onCloseConversations).not.toHaveBeenCalled();

  // Right-click the middle tab and choose "Close tabs to the right".
  const secondTab = screen.getByRole("tab", { name: "Second chat" });
  await userEvent.click(secondTab, { button: "right" });
  await expect.element(page.getByRole("menuitem", { name: /^Close tab\b/ })).toBeEnabled();
  await expect
    .element(page.getByRole("menuitem", { name: "Close tabs to the left" }))
    .toBeEnabled();
  const closeRightItem = page.getByRole("menuitem", { name: "Close tabs to the right" });
  await expect.element(closeRightItem).toBeEnabled();
  await userEvent.click(closeRightItem);

  expect(onCloseConversations).toHaveBeenCalledWith({
    conversationIds: ["conv-3"],
    closeDraft: false,
    preferredFallbackId: "conv-2",
  });

  // Right-click the leftmost tab: "Close tabs to the left" is disabled, "Close all tabs" closes all 3.
  onCloseConversations.mockClear();
  const firstTab = screen.getByRole("tab", { name: "First chat" });
  await userEvent.click(firstTab, { button: "right" });
  await expect
    .element(page.getByRole("menuitem", { name: "Close tabs to the left" }))
    .toBeDisabled();
  const closeAllItem = page.getByRole("menuitem", { name: "Close all tabs" });
  await expect.element(closeAllItem).toBeEnabled();
  await userEvent.click(closeAllItem);

  expect(onCloseConversations).toHaveBeenCalledWith({
    conversationIds: ["conv-1", "conv-2", "conv-3"],
    closeDraft: false,
    preferredFallbackId: null,
  });
});

function MixedSessionHeader({ current }: { readonly current: SessionTab }) {
  const globalTabs = useSessionTabs(current);
  if (current.kind === "project")
    return <div className="flex min-w-0 items-center px-2 py-1">{globalTabs?.strip}</div>;
  return (
    <div className="flex min-w-0 items-center gap-2 px-2 py-1">
      <BotConversationTabBar
        sessionStrip={globalTabs?.strip}
        conversations={[makeConversation("conv", "本周运营总结", "2026-12-18T11:00:00.000Z")]}
        selectedConversationId="conv"
        isDraftConversation={false}
        conversationStatusById={new Map()}
        onSelectConversation={vi.fn()}
        onCloseConversation={vi.fn()}
        onOpenNewChat={vi.fn()}
        onCloseNewChat={vi.fn()}
      />
    </div>
  );
}

it("keeps Bot and project sessions reachable from a narrow header and returns to the previous project draft on close", async () => {
  const initial = { width: window.innerWidth, height: window.innerHeight };
  const env = EnvironmentId.make("local");
  const bot = {
    kind: "bot",
    environmentId: env,
    threadId: ThreadId.make("botvis:conv:conv"),
    botId: "bot-1",
    conversationId: "conv",
    owner: "运营助手",
    title: "本周运营总结",
  } as const;
  const first = {
    kind: "project",
    environmentId: env,
    threadId: ThreadId.make("one"),
    owner: "Botvis",
    title: "优化会话切换",
    draftId: null,
  } as const;
  const draft = { ...first, threadId: ThreadId.make("two"), title: "新会话", draftId: "draft-two" };
  try {
    using _menuCleanup = { [Symbol.dispose]: () => dismissContextMenu() };
    await using screen = await render(<MixedSessionHeader current={bot} />);
    using popup = vi.spyOn(window, "open").mockImplementation(() => Object.create(null));
    await screen.rerender(<MixedSessionHeader current={first} />);
    await screen.rerender(<MixedSessionHeader current={draft} />);
    const openWindow = page.getByRole("menuitem", { name: "Open in new window" });
    await userEvent.click(
      screen.getByRole("button", { name: "运营助手 · 本周运营总结", exact: true }),
      { button: "right" },
    );
    await userEvent.click(openWindow);
    expect(popup.mock.calls.at(-1)?.[0]).toBe(
      window.location.origin + "/botvis?environmentId=local&botId=bot-1&conversationId=conv",
    );
    expect(screen.router?.state.location.pathname).toBe("/");
    expect(sessionTabs.getSnapshot()).toEqual([bot, first, draft]);
    await userEvent.click(screen.getByRole("button", { name: "Botvis · 新会话", exact: true }), {
      button: "right",
    });
    await userEvent.click(openWindow);
    expect(popup.mock.calls.at(-1)?.[0]).toBe(window.location.origin + "/draft/draft-two");
    await userEvent.click(
      screen.getByRole("button", { name: "Botvis · 优化会话切换", exact: true }),
    );
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/local/one"));
    await screen.rerender(<MixedSessionHeader current={first} />);
    await userEvent.click(screen.getByRole("button", { name: "Botvis · 新会话", exact: true }));
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/draft/draft-two"));
    await screen.rerender(<MixedSessionHeader current={draft} />);
    await userEvent.click(
      screen.getByRole("button", { name: "运营助手 · 本周运营总结", exact: true }),
    );
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/botvis"));
    await screen.rerender(<MixedSessionHeader current={bot} />);
    const strip = screen.getByRole("navigation");
    await expect.element(strip).toBeVisible();
    for (const [width, height] of [
      [1440, 900],
      [820, 1180],
      [390, 844],
      [320, 640],
    ] as const) {
      await page.viewport(width, height);
      await expect
        .element(screen.getByRole("button", { name: "New Chat", exact: true }))
        .toBeVisible();
      await vi.waitFor(() => {
        const active = screen.container
          .querySelector('[aria-current="page"]')!
          .getBoundingClientRect();
        const port = strip.element().getBoundingClientRect();
        expect(active.left).toBeGreaterThanOrEqual(port.left - 1);
        expect(active.right).toBeLessThanOrEqual(port.right + 1);
        expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
      });
      const dir = import.meta.env.VITE_SESSION_TABS_SCREENSHOTS;
      if (dir) {
        await userEvent.click(
          strip.getByRole("button", { name: "运营助手 · 本周运营总结", exact: true }),
          { button: "right" },
        );
        await expect.element(openWindow).toBeVisible();
        await page.screenshot({ path: dir + "/window-" + width + ".png" });
        dismissContextMenu();
      }
    }
    await userEvent.click(
      strip.getByRole("button", { name: "Botvis · 优化会话切换", exact: true }),
      { button: "right" },
    );
    await userEvent.click(openWindow);
    expect(popup.mock.calls.at(-1)?.[0]).toBe(window.location.origin + "/local/one");
    expect(screen.router?.state.location.pathname).toBe("/botvis");
    await userEvent.click(strip.getByRole("button", { name: /Close tab .*优化会话切换/ }));
    await expect
      .element(strip.getByRole("button", { name: /优化会话切换/ }))
      .not.toBeInTheDocument();
    await userEvent.click(strip.getByRole("button", { name: /Close tab .*本周运营总结/ }));
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/draft/draft-two"));
    await screen.rerender(<MixedSessionHeader current={draft} />);
    await screen.rerender(<MixedSessionHeader current={first} />);
    const mac = navigator.platform.startsWith("Mac");
    const close = new KeyboardEvent("keydown", {
      key: "w",
      code: "KeyW",
      metaKey: mac,
      ctrlKey: !mac,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(close);
    expect(close.defaultPrevented).toBe(true);
    await expect.element(screen.getByRole("navigation")).not.toBeInTheDocument();
    expect(sessionTabs.getSnapshot()).toEqual([draft]);
  } finally {
    sessionTabs.removeWhere(() => true);
    await page.viewport(initial.width, initial.height);
  }
});
