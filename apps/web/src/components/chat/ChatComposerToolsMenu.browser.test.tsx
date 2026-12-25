import { FolderOpenIcon, GlobeIcon, TerminalIcon } from "lucide-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ChatComposerToolsMenu } from "./ChatComposerToolsMenu";
import type { ChatToolsMenuGroup } from "./ChatComposerToolsMenu.logic";

function createGroups(callbacks: {
  onFiles: () => void;
  onBrowser: () => void;
  onCommands: () => void;
}): ReadonlyArray<ChatToolsMenuGroup> {
  return [
    {
      id: "current",
      label: "Current chat",
      items: [
        {
          id: "files",
          label: "Files",
          icon: FolderOpenIcon,
          shortcut: "F",
          active: false,
          onSelect: callbacks.onFiles,
        },
        {
          id: "browser",
          label: "Browser",
          icon: GlobeIcon,
          shortcut: "B",
          active: true,
          onSelect: callbacks.onBrowser,
        },
      ],
    },
    {
      id: "tasks",
      label: "Tasks & commands",
      items: [
        {
          id: "commands",
          label: "Quick Commands",
          icon: TerminalIcon,
          shortcut: "Q",
          badgeLabel: "2 background",
          badgeTone: "running",
          onSelect: callbacks.onCommands,
        },
      ],
    },
  ];
}

it("toggles upward menu on click, dismisses on Escape and outside click, and preserves draft", async () => {
  const onFiles = vi.fn();
  const onBrowser = vi.fn();
  const onCommands = vi.fn();
  const groups = createGroups({ onFiles, onBrowser, onCommands });

  await using _screen = await render(
    <div className="flex h-[560px] w-[720px] flex-col justify-between p-6">
      <button type="button">Outside area</button>
      <div className="rounded-xl border border-border p-3">
        <textarea aria-label="Draft message" defaultValue="keep my draft" />
        <div className="mt-2 flex justify-end">
          <ChatComposerToolsMenu label="Chat tools" groups={groups} />
        </div>
      </div>
    </div>,
    {
      // Pure menu component test does not read route state.
      router: false,
    },
  );

  const trigger = page.getByRole("button", { name: "Chat tools" });
  const draft = page.getByRole("textbox", { name: "Draft message" });

  // Closed by default
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();

  // Open on click, close on second click
  await trigger.click();
  await expect.element(page.getByRole("menu")).toBeVisible();
  await trigger.click();
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();

  // Close on Escape
  await trigger.click();
  await expect.element(page.getByRole("menu")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();

  // Close on outside click and preserve draft
  await trigger.click();
  await expect.element(page.getByRole("menu")).toBeVisible();
  await page.getByRole("button", { name: "Outside area" }).click();
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  await expect.element(draft).toHaveValue("keep my draft");

  // Single-letter shortcut inside open menu invokes matching item and closes menu
  await trigger.click();
  const browserItem = page.getByRole("menuitem", { name: /Browser/ });
  await expect.element(browserItem).toHaveAttribute("data-active", "true");
  await expect.element(browserItem).toHaveAttribute("aria-current", "true");
  expect(browserItem.element().querySelector('[data-slot="menu-shortcut"]')).toBeNull();
  await userEvent.keyboard("f");
  expect(onFiles).toHaveBeenCalledTimes(1);
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  await expect.element(draft).toHaveValue("keep my draft");
});
