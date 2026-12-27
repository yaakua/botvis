import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type EnvironmentId,
  type ServerConfig,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import {
  CHATGPT_USAGE_LIMIT_CODE,
  CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
} from "@t3tools/shared/usageLimits";
import * as Clipboard from "expo-clipboard";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

type ButtonProps = { label: string; disabled?: boolean; onPress: () => void };

vi.mock("react-native", () => ({
  Linking: { openURL: vi.fn() },
  Pressable: ({ children, disabled, onPress }: ButtonProps & { children: ReactNode }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "uuid-1" }));
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    className,
    accessibilityRole,
  }: {
    children: ReactNode;
    className?: string;
    accessibilityRole?: string;
  }) => (
    <span className={className} role={accessibilityRole}>
      {children}
    </span>
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, disabled, onPress }: ButtonProps) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
const mockState = {
  updateMetadata: vi.fn(),
  startTurn: vi.fn(),
};
vi.mock("../../state/threads", () => ({
  threadEnvironment: { updateMetadata: "updateMetadata", startTurn: "startTurn" },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (cmd: string) =>
    cmd === "startTurn" ? mockState.startTurn : mockState.updateMetadata,
}));

import { UsageLimitRecoveryCard } from "./UsageLimitRecoveryCard";

const DAY_MS = 24 * 60 * 60 * 1000;

function failedThread(
  resetAt: string | null,
  lastErrorCode?: string,
  lastErrorClass = "usage_limit",
): EnvironmentThreadShell {
  return {
    id: "thread-1",
    updatedAt: new Date(0).toISOString(),
    snoozedUntil: null,
    latestRun: { runId: "run-1", completedAt: new Date(0).toISOString() },
    limitRecovery: null,
    runtime: { status: "failed", lastErrorClass, lastErrorCode, usageLimitResetAt: resetAt },
  } as unknown as EnvironmentThreadShell;
}

describe("UsageLimitRecoveryCard", () => {
  // Older servers report ChatGPT sharing limits as provider errors and may store a reset.
  it.each([
    [CHATGPT_USAGE_LIMIT_CODE, "usage_limit", null, ["Manage usage"]],
    [CHATGPT_WORKSPACE_USAGE_LIMIT_CODE, "usage_limit", null, ["Copy request for admin"]],
    [CHATGPT_USAGE_LIMIT_CODE, "provider_error", null, ["Manage usage"]],
    [
      CHATGPT_USAGE_LIMIT_CODE,
      "usage_limit",
      new Date(DAY_MS).toISOString(),
      ["Manage usage", "Resume at reset", "Snooze until reset"],
    ],
  ])("shows one ChatGPT notice for %s (%s, reset %s)", (code, errorClass, resetAt, actions) => {
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    act(() =>
      root.render(
        <UsageLimitRecoveryCard
          thread={failedThread(resetAt, code, errorClass)}
          environmentId={"env-1" as EnvironmentId}
        />,
      ),
    );
    expect(container.textContent).toContain("ChatGPT usage limit reached");
    expect(container.textContent).not.toContain("did not report a reset time");
    expect([...container.querySelectorAll("button")].map((button) => button.textContent)).toEqual(
      actions,
    );
  });

  it("drops a failed copy's error once a retry copies the request", async () => {
    vi.mocked(Clipboard.setStringAsync)
      .mockRejectedValueOnce(new Error("denied"))
      .mockResolvedValueOnce(true);
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    act(() =>
      root.render(
        <UsageLimitRecoveryCard
          thread={failedThread(null, CHATGPT_WORKSPACE_USAGE_LIMIT_CODE)}
          environmentId={"env-1" as EnvironmentId}
        />,
      ),
    );
    const copy = () => container.querySelector("button")!.click();
    await act(async () => copy());
    expect(container.textContent).toContain("Could not copy the request");
    await act(async () => copy());
    expect(container.textContent).toContain("Request copied");
    expect(container.textContent).not.toContain("Could not copy the request");
  });

  it("ignores a second copy while the first is still in flight", async () => {
    const first = Promise.withResolvers<boolean>();
    vi.mocked(Clipboard.setStringAsync).mockReset().mockReturnValueOnce(first.promise);
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    act(() =>
      root.render(
        <UsageLimitRecoveryCard
          thread={failedThread(null, CHATGPT_WORKSPACE_USAGE_LIMIT_CODE)}
          environmentId={"env-1" as EnvironmentId}
        />,
      ),
    );
    const copy = () => container.querySelector("button")!.click();
    act(() => copy());
    act(() => copy());
    expect(Clipboard.setStringAsync).toHaveBeenCalledTimes(1);
    await act(async () => first.resolve(true));
    expect(container.textContent).toContain("Request copied");
  });

  it("disables Snooze once a reset more than 24.8 days away passes", () => {
    using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
    vi.useFakeTimers({ now: 0 });
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    act(() =>
      root.render(
        <UsageLimitRecoveryCard
          thread={failedThread(new Date(30 * DAY_MS).toISOString())}
          environmentId={"env-1" as EnvironmentId}
        />,
      ),
    );
    const snooze = () =>
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Snooze until reset",
      );
    expect(snooze()?.disabled).toBe(false);

    act(() => vi.advanceTimersByTime(30 * DAY_MS));

    expect(snooze()?.disabled).toBe(true);
  });

  it("offers switching to a healthy sibling account and notes when auto-switch is off", async () => {
    mockState.startTurn.mockReset().mockResolvedValue(AsyncResult.success(undefined));
    const onChooseAccount = vi.fn();
    const onAccountSwitched = vi.fn();
    const exhaustedId = ProviderInstanceId.make("antigravity");
    const healthyId = ProviderInstanceId.make("antigravity_backup");
    const serverConfig = {
      providers: [
        {
          instanceId: exhaustedId,
          driver: ProviderDriverKind.make("antigravity"),
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
          rateLimitedUntil: new Date(DAY_MS).toISOString(),
          models: [{ slug: "gemini-4-neon", name: "4 Neon", isDefault: true, isCustom: false }],
        },
        {
          instanceId: healthyId,
          driver: ProviderDriverKind.make("antigravity"),
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
          models: [{ slug: "gemini-4-neon", name: "4 Neon", isDefault: true, isCustom: false }],
        },
      ],
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        autoSwitchProviderAccounts: false,
        providerInstances: {
          ...DEFAULT_SERVER_SETTINGS.providerInstances,
          [exhaustedId]: {
            driver: ProviderDriverKind.make("antigravity"),
            enabled: true,
          },
          [healthyId]: {
            driver: ProviderDriverKind.make("antigravity"),
            enabled: true,
          },
        },
      },
    } as unknown as ServerConfig;
    const thread = {
      ...failedThread(new Date(DAY_MS).toISOString()),
      projectId: "proj-1",
      runtimeMode: "full-access",
      interactionMode: "default",
      modelSelection: { instanceId: exhaustedId, model: "gemini-4-neon" },
    } as unknown as EnvironmentThreadShell;

    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    act(() =>
      root.render(
        <UsageLimitRecoveryCard
          thread={thread}
          environmentId={"env-1" as EnvironmentId}
          serverConfig={serverConfig}
          canSwitchAccount
          onChooseAccount={onChooseAccount}
          onAccountSwitched={onAccountSwitched}
        />,
      ),
    );

    expect(container.textContent).toContain("Auto-switch is off.");
    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Switch account & continue",
      "Choose account",
      "Resume at reset",
      "Snooze until reset",
    ]);

    await act(async () => buttons[0]!.click());
    expect(mockState.startTurn).toHaveBeenCalledTimes(1);
    expect(mockState.startTurn.mock.calls[0]?.[0]).toMatchObject({
      environmentId: "env-1",
      input: {
        threadId: "thread-1",
        modelSelection: { instanceId: healthyId, model: "gemini-4-neon" },
        dispatchMode: "start",
      },
    });
    expect(onAccountSwitched).toHaveBeenCalledWith({
      instanceId: healthyId,
      model: "gemini-4-neon",
    });

    act(() => buttons[1]!.click());
    expect(onChooseAccount).toHaveBeenCalledTimes(1);
  });

  it("evaluates sibling accounts against rateLimitedModelSelection even when draft switched providers, and renders readable error text", async () => {
    mockState.startTurn
      .mockReset()
      .mockResolvedValue(AsyncResult.fail(new Error("Could not switch right now.")));
    const codexExhausted = ProviderInstanceId.make("codex");
    const codexHealthy = ProviderInstanceId.make("codex_backup");
    const antigravityDraft = ProviderInstanceId.make("antigravity");
    const serverConfig = {
      providers: [
        {
          instanceId: codexExhausted,
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
          rateLimitedUntil: new Date(DAY_MS).toISOString(),
          models: [{ slug: "gpt-5.3-codex", name: "6.3 Astra", isDefault: true, isCustom: false }],
        },
        {
          instanceId: codexHealthy,
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
          models: [{ slug: "gpt-5.3-codex", name: "6.3 Astra", isDefault: true, isCustom: false }],
        },
        {
          instanceId: antigravityDraft,
          driver: ProviderDriverKind.make("antigravity"),
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
          models: [{ slug: "gemini-4-neon", name: "Neon", isDefault: true, isCustom: false }],
        },
      ],
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        autoSwitchProviderAccounts: true,
        providerInstances: {
          ...DEFAULT_SERVER_SETTINGS.providerInstances,
          [codexExhausted]: { driver: ProviderDriverKind.make("codex"), enabled: true },
          [codexHealthy]: { driver: ProviderDriverKind.make("codex"), enabled: true },
          [antigravityDraft]: { driver: ProviderDriverKind.make("antigravity"), enabled: true },
        },
      },
    } as unknown as ServerConfig;
    // Simulates ThreadRouteScreen overlaying draftModelSelection onto selectedThread.modelSelection.
    const thread = {
      ...failedThread(new Date(DAY_MS).toISOString()),
      projectId: "proj-1",
      runtimeMode: "full-access",
      interactionMode: "default",
      modelSelection: { instanceId: antigravityDraft, model: "gemini-4-neon" },
    } as unknown as EnvironmentThreadShell;

    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    act(() =>
      root.render(
        <UsageLimitRecoveryCard
          thread={thread}
          environmentId={"env-1" as EnvironmentId}
          serverConfig={serverConfig}
          rateLimitedModelSelection={{ instanceId: codexExhausted, model: "gpt-5.3-codex" }}
          draftModelSelection={{ instanceId: antigravityDraft, model: "gemini-4-neon" }}
          canSwitchAccount
          onChooseAccount={() => {}}
        />,
      ),
    );

    const switchButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Switch account & continue",
    );
    expect(switchButton).toBeDefined();

    await act(async () => switchButton!.click());
    expect(mockState.startTurn).toHaveBeenCalledTimes(1);
    expect(mockState.startTurn.mock.calls[0]?.[0]).toMatchObject({
      input: {
        modelSelection: { instanceId: codexHealthy, model: "gpt-5.3-codex" },
      },
    });
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Could not switch right now.");
    expect(alert?.getAttribute("class")).toContain("text-danger-foreground");
  });
});
