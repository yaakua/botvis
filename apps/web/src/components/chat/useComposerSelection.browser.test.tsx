import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const mocks = vi.hoisted(() => ({
  setModelSelection: null as ((value: unknown) => Promise<AtomCommandResult<void, unknown>>) | null,
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() => (value: unknown) => mocks.setModelSelection?.(value)) as never,
}));

vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      threadShellAtom: ((ref: { threadId: string }) => shellAtom(ref.threadId)) as never,
    },
  };
});

import { render } from "../../../test/render";
import {
  DraftId,
  deriveEffectiveComposerModelState,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { useComposerSelection } from "./useComposerSelection";

// Kept alive so a shell set before the hook mounts is still there when it saves a pick.
const shellAtom = Atom.family((_threadId: string) => Atom.make<unknown>(null).pipe(Atom.keepAlive));

function setup() {
  const setModelSelection = vi.fn<(value: unknown) => Promise<AtomCommandResult<void, unknown>>>();
  mocks.setModelSelection = setModelSelection;
  return { setModelSelection };
}

const environmentId = EnvironmentId.make("environment-local");
const cursor = ProviderInstanceId.make("cursor");
const stored = createModelSelection(cursor, "claude-opus-5-5", [{ id: "effort", value: "medium" }]);

const antigravity = ProviderInstanceId.make("antigravity");
const providers: ReadonlyArray<ServerProvider> = [
  {
    instanceId: cursor,
    driver: ProviderDriverKind.make("cursor"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [{ slug: "auto-smart", name: "Auto", isCustom: false, capabilities: {} }],
    slashCommands: [],
    skills: [],
  },
  {
    instanceId: antigravity,
    driver: ProviderDriverKind.make("antigravity"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [{ slug: "gemini-4-helium", name: "Gemini Helium", isCustom: false, capabilities: {} }],
    slashCommands: [],
    skills: [],
  },
];

// The hook reads only the thread's identity and stored selection.
function cursorThread(id: string) {
  return { environmentId, id: ThreadId.make(id), modelSelection: stored } as EnvironmentThreadShell;
}

function Picker(props: {
  thread: EnvironmentThreadShell;
  runtime: Parameters<typeof useComposerSelection>[0]["activeRuntime"];
  instanceId?: ProviderInstanceId;
  model?: string;
  selectOptions?: { focusComposer?: boolean; autoContinue?: boolean; ignoreDraftContent?: boolean };
  usageLimitRecovery?: Parameters<typeof useComposerSelection>[0]["usageLimitRecovery"];
  composerDraftTarget?: ComposerThreadTarget;
  isLocalDraftThread?: boolean;
}) {
  const { onProviderModelSelectStable } = useComposerSelection({
    environmentId,
    composerDraftTarget:
      props.composerDraftTarget ?? scopeThreadRef(environmentId, props.thread.id),
    draftThread: null,
    activeThread: props.thread,
    activeRuntime: props.runtime,
    activeProjectSettings: { settings: { newWorktreesStartFromOrigin: false } },
    settings: DEFAULT_UNIFIED_SETTINGS,
    providerStatuses: providers,
    lockedProvider: null,
    supportsProviderSwitchingViaHandoff: true,
    multipleModelSelections: null,
    runtimeMode: "full-access",
    isLocalDraftThread: props.isLocalDraftThread ?? false,
    canOverrideServerThreadEnvMode: false,
    setPendingServerThreadEnvModeEntry: () => {},
    setPendingServerThreadStartFromOriginByThreadId: () => {},
    scheduleComposerFocus: () => {},
    usageLimitRecovery: props.usageLimitRecovery ?? null,
  });
  return (
    <button
      type="button"
      onClick={() =>
        onProviderModelSelectStable(
          props.instanceId ?? cursor,
          props.model ?? stored.model,
          props.selectOptions,
        )
      }
    >
      Pick the model
    </button>
  );
}

it("keeps a Cursor thread's stored model and options when the user re-picks its unavailable row", async () => {
  setup();
  const thread = cursorThread("thread-cursor");
  await using _screen = await render(<Picker thread={thread} runtime={null} />);
  await page.getByRole("button", { name: "Pick the model" }).click();

  await vi.waitFor(() => {
    const draft = useComposerDraftStore
      .getState()
      .getComposerDraft(scopeThreadRef(environmentId, thread.id));
    expect(draft?.modelSelectionByProvider[cursor] ?? thread.modelSelection).toEqual(stored);
  });
});

it("switches back to the thread's stored model while the session runs on another instance", async () => {
  setup();
  const thread = cursorThread("thread-cursor-handoff");
  const runtime = { providerInstanceId: ProviderInstanceId.make("codex") } as Parameters<
    typeof useComposerSelection
  >[0]["activeRuntime"];
  await using _screen = await render(<Picker thread={thread} runtime={runtime} />);
  await page.getByRole("button", { name: "Pick the model" }).click();

  await vi.waitFor(() => {
    const draft = useComposerDraftStore
      .getState()
      .getComposerDraft(scopeThreadRef(environmentId, thread.id));
    expect(draft?.activeProvider).toBe(cursor);
    expect(
      deriveEffectiveComposerModelState({
        draft,
        threadStarted: true,
        providers,
        selectedProvider: ProviderDriverKind.make("cursor"),
        selectedInstanceId: cursor,
        threadModelSelection: thread.modelSelection,
        projectModelSelection: null,
        settings: DEFAULT_UNIFIED_SETTINGS,
      }),
    ).toEqual({ selectedModel: stored.model, modelOptions: { [cursor]: stored.options } });
  });
});

it("saves a re-picked model again when its first save failed", async () => {
  const { setModelSelection } = setup();
  setModelSelection
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("offline"))))
    .mockResolvedValue(AsyncResult.success(undefined));
  const thread = cursorThread("thread-cursor-retry");
  appAtomRegistry.set(shellAtom(thread.id), thread);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker thread={thread} runtime={null} model="auto-smart" />
    </AppAtomRegistryProvider>,
  );
  const pick = page.getByRole("button", { name: "Pick the model" });
  await pick.click();
  await vi.waitFor(() => expect(setModelSelection).toHaveBeenCalledTimes(1));
  await pick.click();

  const autoSave = expect.objectContaining({
    input: {
      threadId: thread.id,
      modelSelection: expect.objectContaining({ instanceId: cursor, model: "auto-smart" }),
    },
  });
  await vi.waitFor(() => expect(setModelSelection.mock.calls).toEqual([[autoSave], [autoSave]]));
});

it("saves a pick of a seeded model the started thread does not show", async () => {
  const { setModelSelection } = setup();
  setModelSelection.mockResolvedValue(AsyncResult.success(undefined));
  const thread = cursorThread("thread-cursor-seeded");
  appAtomRegistry.set(shellAtom(thread.id), thread);
  useComposerDraftStore
    .getState()
    .setModelSelection(
      scopeThreadRef(environmentId, thread.id),
      createModelSelection(cursor, "auto-smart"),
    );
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker thread={thread} runtime={null} model="auto-smart" />
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();

  await vi.waitFor(() =>
    expect(setModelSelection).toHaveBeenCalledWith(
      expect.objectContaining({
        input: {
          threadId: thread.id,
          modelSelection: expect.objectContaining({ instanceId: cursor, model: "auto-smart" }),
        },
      }),
    ),
  );
});

it("stores model picks under composerDraftTarget for unregistered bot draft IDs", async () => {
  setup();
  const botDraftId = DraftId.make("botvis:draft:bot-1");
  const thread = cursorThread("botvis:draft:bot-1");
  await using _screen = await render(
    <Picker
      thread={thread}
      runtime={null}
      model="auto-smart"
      composerDraftTarget={botDraftId}
      isLocalDraftThread
    />,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();

  await vi.waitFor(() => {
    const draft = useComposerDraftStore.getState().getComposerDraft(botDraftId);
    expect(draft?.modelSelectionExplicit).toBe(true);
    expect(draft?.activeProvider).toBe(cursor);
    expect(draft?.modelSelectionByProvider[cursor]?.model).toBe("auto-smart");
  });
});

it("auto-continues when switching to a healthy agent on a usage-limit-blocked thread", async () => {
  const { setModelSelection } = setup();
  const onAutoContinue = vi.fn(async () => {});
  const thread = cursorThread("thread-limit-auto-continue");
  const runId = RunId.make("run-limited-1");
  await using _screen = await render(
    <Picker
      thread={thread}
      runtime={null}
      instanceId={antigravity}
      model="gemini-4-helium"
      usageLimitRecovery={{ runId, blocked: true, canContinue: true, onAutoContinue }}
    />,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();

  await vi.waitFor(() => {
    expect(onAutoContinue).toHaveBeenCalledWith(
      { instanceId: antigravity, model: "gemini-4-helium" },
      runId,
    );
  });
  expect(setModelSelection).not.toHaveBeenCalled();
});

it("skips auto-continue when the composer has unsent text unless triggered from the account chooser", async () => {
  setup();
  const onAutoContinue = vi.fn(async () => {});
  const thread = cursorThread("thread-limit-draft-text");
  const target = scopeThreadRef(environmentId, thread.id);
  const runId = RunId.make("run-limited-2");
  useComposerDraftStore.getState().setPrompt(target, "follow-up question");
  await using screen = await render(
    <Picker
      thread={thread}
      runtime={null}
      instanceId={antigravity}
      model="gemini-4-helium"
      usageLimitRecovery={{ runId, blocked: true, canContinue: true, onAutoContinue }}
    />,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();
  expect(onAutoContinue).not.toHaveBeenCalled();

  await screen.rerender(
    <Picker
      thread={thread}
      runtime={null}
      instanceId={antigravity}
      model="gemini-4-helium"
      selectOptions={{ ignoreDraftContent: true }}
      usageLimitRecovery={{ runId, blocked: true, canContinue: true, onAutoContinue }}
    />,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();
  await vi.waitFor(() => {
    expect(onAutoContinue).toHaveBeenCalledWith(
      { instanceId: antigravity, model: "gemini-4-helium" },
      runId,
    );
  });
});

it("does not auto-continue when autoContinue is disabled for multi-model toggling", async () => {
  setup();
  const onAutoContinue = vi.fn(async () => {});
  const thread = cursorThread("thread-limit-multimodel");
  const runId = RunId.make("run-limited-3");
  await using _screen = await render(
    <Picker
      thread={thread}
      runtime={null}
      instanceId={antigravity}
      model="gemini-4-helium"
      selectOptions={{ focusComposer: false, autoContinue: false }}
      usageLimitRecovery={{ runId, blocked: true, canContinue: true, onAutoContinue }}
    />,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();
  expect(onAutoContinue).not.toHaveBeenCalled();
});

it("auto-continues when re-picking an already-drafted healthy agent on a blocked thread", async () => {
  setup();
  const onAutoContinue = vi.fn(async () => {});
  const thread = cursorThread("thread-limit-repick-draft");
  const target = scopeThreadRef(environmentId, thread.id);
  const runId = RunId.make("run-limited-4");
  useComposerDraftStore
    .getState()
    .setModelSelection(target, createModelSelection(antigravity, "gemini-4-helium"), {
      explicit: true,
    });
  await using _screen = await render(
    <Picker
      thread={thread}
      runtime={null}
      instanceId={antigravity}
      model="gemini-4-helium"
      usageLimitRecovery={{ runId, blocked: true, canContinue: true, onAutoContinue }}
    />,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();
  await vi.waitFor(() => {
    expect(onAutoContinue).toHaveBeenCalledWith(
      { instanceId: antigravity, model: "gemini-4-helium" },
      runId,
    );
  });
});
