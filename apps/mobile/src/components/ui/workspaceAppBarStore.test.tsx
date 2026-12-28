import { describe, expect, it, vi } from "vite-plus/test";

import { createWorkspaceAppBarStore, type WorkspaceAppBarProps } from "./workspaceAppBarStore";

function TitleStub(_props: { readonly label: string; readonly onPress: () => void }) {
  return null;
}

describe("createWorkspaceAppBarStore", () => {
  it("suppresses redundant host emits while still routing actions to the latest callbacks", () => {
    const store = createWorkspaceAppBarStore();
    const listener = vi.fn();
    store.subscribe(listener);

    const owner = {};
    const stablePress = vi.fn();
    const firstOpen = vi.fn();
    const secondOpen = vi.fn();
    const firstSelect = vi.fn();
    const secondSelect = vi.fn();

    const makeProps = (
      onOpen: () => void,
      onSelect: (id: string) => void,
      overrides: Partial<WorkspaceAppBarProps> = {},
    ): WorkspaceAppBarProps => ({
      title: "Botvis, Bots",
      titleContent: <TitleStub label="Bots" onPress={stablePress} />,
      search: {
        accessibilityLabel: "Search Bots",
        active: false,
        field: <TitleStub label="field" onPress={stablePress} />,
        onOpen,
        onClose: vi.fn(),
      },
      filter: {
        accessibilityLabel: "Filter Bots",
        icon: "line.3.horizontal.decrease.circle",
        actions: [{ id: "all", title: "All Bots", state: "on" }],
        onSelect,
      },
      ...overrides,
    });

    store.set(owner, makeProps(firstOpen, firstSelect));
    expect(listener).toHaveBeenCalledTimes(1);

    // Equivalent commit with fresh wrapper objects & closures must not re-emit to Compose.
    store.set(owner, makeProps(secondOpen, secondSelect));
    expect(listener).toHaveBeenCalledTimes(1);

    // Invoking store actions still reaches the latest callbacks.
    store.invokeSearchOpen();
    store.invokeFilterSelect("all");
    expect(firstOpen).not.toHaveBeenCalled();
    expect(secondOpen).toHaveBeenCalledOnce();
    expect(firstSelect).not.toHaveBeenCalled();
    expect(secondSelect).toHaveBeenCalledWith("all");

    // Visual changes (filter state, active search, or owner change) still emit immediately.
    store.set(
      owner,
      makeProps(secondOpen, secondSelect, {
        filter: {
          accessibilityLabel: "Filter Bots",
          icon: "line.3.horizontal.decrease.circle.fill",
          actions: [{ id: "all", title: "All Bots", state: "off" }],
          onSelect: secondSelect,
        },
      }),
    );
    expect(listener).toHaveBeenCalledTimes(2);

    store.set(
      owner,
      makeProps(secondOpen, secondSelect, {
        search: {
          accessibilityLabel: "Search Bots",
          active: true,
          field: <TitleStub label="active" onPress={stablePress} />,
          onOpen: secondOpen,
          onClose: vi.fn(),
        },
      }),
    );
    expect(listener).toHaveBeenCalledTimes(3);

    store.set({}, makeProps(secondOpen, secondSelect));
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it("tracks pillAction visual changes and routes clicks to the latest handler", () => {
    const store = createWorkspaceAppBarStore();
    const listener = vi.fn();
    store.subscribe(listener);

    const owner = {};
    const firstMarkRead = vi.fn();
    const secondMarkRead = vi.fn();

    store.set(owner, {
      title: "Botvis, Sessions",
      pillAction: {
        label: "一键已读",
        accessibilityLabel: "一键已读（3 条未读）",
        icon: "checkmark.circle",
        onPress: firstMarkRead,
      },
    });
    expect(listener).toHaveBeenCalledTimes(1);

    // Same visual props with fresh callback should not re-emit.
    store.set(owner, {
      title: "Botvis, Sessions",
      pillAction: {
        label: "一键已读",
        accessibilityLabel: "一键已读（3 条未读）",
        icon: "checkmark.circle",
        onPress: secondMarkRead,
      },
    });
    expect(listener).toHaveBeenCalledTimes(1);

    store.invokePillAction();
    expect(firstMarkRead).not.toHaveBeenCalled();
    expect(secondMarkRead).toHaveBeenCalledOnce();

    // Hiding pillAction when switching tabs emits immediately.
    store.set(owner, {
      title: "Botvis, Sessions",
      pillAction: undefined,
    });
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
