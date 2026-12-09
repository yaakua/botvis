import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
vi.mock("../../state/queries", () => ({
  useComposerPathSearch: () => ({ entries: [], isPending: false }),
  useComposerPullRequestSearch: () => ({ entries: [], isPending: false, error: null }),
  useThreadSearch: () => undefined,
}));
vi.mock("../../state/use-composer-drafts", () => ({
  getComposerDraftSnapshot: vi.fn(),
  setComposerDraftContext: vi.fn(),
  useComposerDraftSelection: () => null,
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "context-id" }));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    providersValueAtom: vi.fn(),
    refreshProviders: Symbol("refreshProviders"),
  },
}));

import { useComposerCommandMenu } from "./use-composer-command-menu";

it("/model clears only its trigger and opens the model picker", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const onChangeDraftMessage = vi.fn();
  const onOpenModelPicker = vi.fn();
  let menu: ReturnType<typeof useComposerCommandMenu> | undefined;
  function Probe() {
    menu = useComposerCommandMenu({
      draftMessage: "fix this /mod",
      ownerKey: "draft",
      environmentId: null,
      projectCwd: null,
      selectedProviderStatus: null,
      hasThread: true,
      hasCompactableConversation: false,
      onChangeDraftMessage,
      onOpenModelPicker,
    });
    return null;
  }

  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  const model = menu?.items.find((item) => item.id === "cmd:model");
  if (!model) throw new Error("Expected /model in the slash menu");
  await act(async () => menu?.onSelect(model));

  expect(onOpenModelPicker).toHaveBeenCalledOnce();
  expect(onChangeDraftMessage).toHaveBeenCalledWith("fix this ");
  act(() => root.unmount());
});

it("Bot Mode @ menu returns only recipients, inserts enabled mentions, and ignores disabled ones", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const onChangeDraftMessage = vi.fn();
  let menu: ReturnType<typeof useComposerCommandMenu> | undefined;
  const recipients = [
    {
      id: "botvis-project:p-1",
      targetId: "p-1",
      name: "yinziai-v3-web",
      description: "/work/yinziai-v3-web",
      group: "project" as const,
      behavior: "inline-mention" as const,
    },
    {
      id: "botvis-project:p-2",
      targetId: "p-2",
      name: "yinziai-unmanaged",
      description: "/work/yinziai-unmanaged",
      group: "project" as const,
      behavior: "inline-mention" as const,
      disabled: true,
      disabledReason: "当前项目不属于当前 Bot 管辖",
    },
  ];
  function Probe() {
    menu = useComposerCommandMenu({
      draftMessage: "check @yinziai",
      ownerKey: "draft",
      environmentId: null,
      projectCwd: "/work/bot-chat",
      selectedProviderStatus: null,
      hasThread: true,
      hasCompactableConversation: false,
      onChangeDraftMessage,
      onOpenModelPicker: vi.fn(),
      recipients,
      disableWorkspacePathSearch: true,
    });
    return null;
  }

  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  expect(menu?.items.map((item) => item.id)).toEqual([
    "recipient:botvis-project:p-1",
    "recipient:botvis-project:p-2",
  ]);

  const disabledItem = menu?.items[1];
  if (!disabledItem) throw new Error("Expected disabled recipient");
  await act(async () => menu?.onSelect(disabledItem));
  expect(onChangeDraftMessage).not.toHaveBeenCalled();

  const enabledItem = menu?.items[0];
  if (!enabledItem) throw new Error("Expected enabled recipient");
  await act(async () => menu?.onSelect(enabledItem));
  expect(onChangeDraftMessage).toHaveBeenCalledWith("check @yinziai-v3-web ");
  act(() => root.unmount());
});
