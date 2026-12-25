// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  auth: null as Record<string, unknown> | null,
  openExternal: vi.fn(async (_url: string) => undefined),
  commands: [] as Array<{ readonly command: string; readonly input: unknown }>,
  logoutShouldFail: false,
}));

vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: state.auth, error: null }),
}));
vi.mock("../../state/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/server")>()),
  serverEnvironment: {
    providerAuthState: () => "auth",
    startProviderAuth: "start",
    respondProviderAuth: "respond",
    completeProviderAuth: "complete",
    cancelProviderAuth: "cancel",
    logoutProviderAuth: "logout",
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: string) => async (input: unknown) => {
    state.commands.push({ command, input });
    if (command === "logout" && state.logoutShouldFail) {
      throw new Error("logout unsupported");
    }
    return { _tag: "Success", value: {} };
  },
}));
vi.mock("../../localApi", () => ({
  ensureLocalApi: () => ({ shell: { openExternal: state.openExternal } }),
}));

import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";

let root: Root;
let container: HTMLDivElement;

const provider: ServerProvider = {
  instanceId: ProviderInstanceId.make("cursor"),
  driver: ProviderDriverKind.make("cursor"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "error",
  auth: { status: "unauthenticated" },
  checkedAt: "2026-10-17T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  setup: { canAuthenticate: true, canInstall: false },
};

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  state.auth = { phase: "idle" };
  state.openExternal.mockClear();
  state.commands.length = 0;
  state.logoutShouldFail = false;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(openBrowserOnStart?: boolean, providerOverride: ServerProvider = provider) {
  act(() => {
    root.render(
      <ProviderAuthenticationSection
        environmentId={EnvironmentId.make("env")}
        environmentLabel="This computer"
        instanceId={providerOverride.instanceId}
        provider={providerOverride}
        readOnly={false}
        {...(openBrowserOnStart === undefined ? {} : { openBrowserOnStart })}
      />,
    );
  });
}

async function signIn(openBrowserOnStart?: boolean, buttonLabel = "Sign in") {
  render(openBrowserOnStart);
  const button = [...container.querySelectorAll("button")].find(
    (element) => element.textContent === buttonLabel,
  );
  await act(async () => button?.click());
  state.auth = {
    phase: "waiting",
    flowId: "flow-1",
    interaction: {
      id: "browser-1",
      type: "browser",
      url: "https://cursor.com/loginDeepControl",
      requiresConsent: false,
      acceptsCallback: false,
    },
  };
  await act(async () => render(openBrowserOnStart));
}

it("opens the sign-in page automatically by default on both initial sign-in and retry", async () => {
  await signIn();
  expect(state.openExternal).toHaveBeenCalledExactlyOnceWith("https://cursor.com/loginDeepControl");

  await act(async () => render());
  expect(state.openExternal).toHaveBeenCalledOnce();

  // Cancelled or failed flow: clicking "Retry sign-in" also auto-opens the browser, including code-paste flows.
  state.openExternal.mockClear();
  state.auth = { phase: "cancelled" };
  render();
  const retryButton = [...container.querySelectorAll("button")].find(
    (element) => element.textContent === "Retry sign-in",
  );
  expect(retryButton).toBeDefined();
  await act(async () => retryButton?.click());
  state.auth = {
    phase: "waiting",
    flowId: "flow-2",
    authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=agy",
    interaction: {
      id: "flow-2",
      type: "credentials",
      fields: [{ name: "code", label: "Code from the Antigravity page", secret: false }],
    },
  };
  await act(async () => render());
  expect(state.openExternal).toHaveBeenCalledExactlyOnceWith(
    "https://accounts.google.com/o/oauth2/v2/auth?state=agy",
  );
  // Fallback "Open browser" button stays available on screen.
  expect(
    [...container.querySelectorAll("button")].some(
      (element) => element.textContent === "Open browser",
    ),
  ).toBe(true);
});

it("does not auto-open the sign-in page when openBrowserOnStart is explicitly false", async () => {
  await signIn(false);
  expect(state.openExternal).not.toHaveBeenCalled();
});

it("offers Re-sign in for signed-in accounts, clearing session before starting sign-in", async () => {
  const signedInProvider: ServerProvider = {
    ...provider,
    instanceId: ProviderInstanceId.make("antigravity"),
    driver: ProviderDriverKind.make("antigravity"),
    status: "ready",
    auth: {
      status: "authenticated",
      type: "oauth-personal",
      email: "billobong0666@gmail.com",
      label: "Google account",
    },
  };
  render(true, signedInProvider);

  const buttons = [...container.querySelectorAll("button")].map((element) => element.textContent);
  expect(buttons).toContain("Re-sign in");
  expect(buttons).toContain("Change account");
  expect(buttons).toContain("Sign out");
  expect(container.textContent).toContain("billobong0666@gmail.com");

  const reSignInButton = [...container.querySelectorAll("button")].find(
    (element) => element.textContent === "Re-sign in",
  );
  await act(async () => reSignInButton?.click());
  expect(state.commands.map((entry) => entry.command)).toEqual(["logout", "start"]);

  // Still proceeds to start sign-in if logout fails.
  state.commands.length = 0;
  state.logoutShouldFail = true;
  await act(async () => reSignInButton?.click());
  expect(state.commands.map((entry) => entry.command)).toEqual(["logout", "start"]);
});
