import { describe, expect, it, vi } from "vite-plus/test";

import {
  buildThreadHeaderIosSubtitle,
  buildThreadHeaderMoreMenu,
  resolveEnvironmentConnectionDotClass,
} from "./threadHeader.logic";

describe("threadHeader.logic", () => {
  it("maps connection states to status dot classes", () => {
    expect(resolveEnvironmentConnectionDotClass("connected")).toBe("bg-emerald-500");
    expect(resolveEnvironmentConnectionDotClass("connecting")).toBe("bg-amber-500");
    expect(resolveEnvironmentConnectionDotClass("reconnecting")).toBe("bg-amber-500");
    expect(resolveEnvironmentConnectionDotClass("offline")).toBe("bg-foreground-tertiary");
    expect(resolveEnvironmentConnectionDotClass(null)).toBe("bg-foreground-tertiary");
  });

  it("composes iOS subtitle with environment label without duplicating it", () => {
    expect(
      buildThreadHeaderIosSubtitle({ environmentLabel: "MacBook Pro", subtitle: "botvis" }),
    ).toBe("MacBook Pro · botvis");
    expect(buildThreadHeaderIosSubtitle({ environmentLabel: "MacBook Pro", subtitle: "" })).toBe(
      "MacBook Pro",
    );
    expect(buildThreadHeaderIosSubtitle({ environmentLabel: null, subtitle: "botvis" })).toBe(
      "botvis",
    );
    expect(
      buildThreadHeaderIosSubtitle({
        environmentLabel: "MacBook Pro",
        subtitle: "botvis · MacBook Pro",
      }),
    ).toBe("botvis · MacBook Pro");
  });

  it("consolidates files, git, and terminal into a single More menu", () => {
    const onToggleFiles = vi.fn();
    const onGit = vi.fn();
    const onTerminal = vi.fn();
    const menu = buildThreadHeaderMoreMenu({
      title: "More actions",
      hasThreadCwd: true,
      filesVisible: false,
      canOpenFiles: true,
      openFilesLabel: "Open files",
      closeFilesLabel: "Close files",
      onToggleFiles,
      gitMenu: {
        title: "Git controls",
        icon: "point.topleft.down.curvedto.point.bottomright.up",
        items: [{ id: "git-1", title: "Review", onPress: onGit }],
      },
      terminalMenu: {
        title: "Terminal",
        icon: "terminal",
        items: [{ id: "term-1", title: "Open new terminal", onPress: onTerminal }],
      },
    });

    expect(menu).not.toBeNull();
    expect(menu?.icon).toBe("ellipsis");
    expect(menu?.items).toHaveLength(3);
    expect(menu?.items[0]).toMatchObject({
      id: "workspace-files",
      title: "Open files",
      icon: "folder",
      disabled: false,
      selected: false,
    });
    expect(menu?.items[1]).toMatchObject({
      id: "workspace-git",
      title: "Git controls",
    });
    expect(menu?.items[2]).toMatchObject({
      id: "workspace-terminal",
      title: "Terminal",
    });
  });

  it("returns null when no workspace tools are available", () => {
    expect(
      buildThreadHeaderMoreMenu({
        title: "More actions",
        hasThreadCwd: false,
        filesVisible: false,
        canOpenFiles: false,
        openFilesLabel: "Open files",
        closeFilesLabel: "Close files",
        onToggleFiles: vi.fn(),
        gitMenu: null,
        terminalMenu: null,
      }),
    ).toBeNull();
  });
});
