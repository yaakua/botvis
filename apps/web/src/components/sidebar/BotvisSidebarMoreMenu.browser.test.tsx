import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import {
  resetSidebarViewModeForTest,
  setSidebarFeedbackUnreadCount,
} from "~/sidebarViewMode/sidebarViewMode";
import {
  __resetBotvisAccountBalanceStoreForTests,
  BOTVIS_ACCOUNT_STATE_PATH,
  BOTVIS_ACCOUNT_WALLET_REFRESH_PATH,
  BOTVIS_BALANCE_POLL_INTERVAL_MS,
} from "~/state/botvisAccountBalance";
import { fakeTimers, render } from "../../../test/render";
import { BotvisSidebarMoreMenu } from "./BotvisSidebarMoreMenu";

const envId = EnvironmentId.make("env-test");

let fetchHandler: (url: string, init?: RequestInit) => Response | Promise<Response> = () =>
  new Response(
    JSON.stringify({
      account: {
        connected: false,
        authType: null,
        user: null,
        wallet: null,
        rechargeUrl: "https://botvis.dev/credits",
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );

vi.mock("@botvis/web", () => ({
  useBotvisEnvironmentId: () => envId,
  useBotvisApi: () => ({
    listCloudBotStoreListings: async () => [],
    listInstalledBotPacks: async () => [],
  }),
}));

vi.mock("~/state/environments", () => ({
  useEnvironmentHttpBaseUrl: () => "http://127.0.0.1:3773",
}));

vi.mock("~/state/environmentFetch", () => ({
  createEnvironmentFetch: (id: EnvironmentId) => (input: RequestInfo | URL, init?: RequestInit) => {
    if (id !== envId) throw new Error("Unexpected environment");
    const url = typeof input === "string" ? input : input.toString();
    return Promise.resolve(fetchHandler(url, init));
  },
}));

function setup(handler: typeof fetchHandler) {
  __resetBotvisAccountBalanceStoreForTests();
  resetSidebarViewModeForTest();
  fetchHandler = handler;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

it("renders signed-in account summary and dispatches secondary menu navigation", async () => {
  const accountPayload = {
    account: {
      connected: true,
      authType: "desktop_oauth",
      user: { id: "usr_1", name: "YangKui", email: "yk@botvis.dev", avatarUrl: null },
      wallet: { balanceCredits: 2450 },
      rechargeUrl: "https://botvis.dev/credits",
    },
  };
  const request = Promise.withResolvers<Response>();
  setup(() => request.promise);

  const close = vi.fn();
  const onNavigateAccount = vi.fn();
  const onNavigateSettings = vi.fn();
  const onNavigateAgentSettings = vi.fn();
  const onNavigateAssets = vi.fn();
  const onNavigateBotStore = vi.fn();
  const onNavigateConnectors = vi.fn();
  const onNavigateUsage = vi.fn();
  const onOpenNewWindow = vi.fn();
  const onNavigateFeedback = vi.fn();
  const noop = vi.fn();

  await using screen = await render(
    <BotvisSidebarMoreMenu
      close={close}
      pullRequestsSupported={false}
      issuesSupported={false}
      onNavigateAccount={onNavigateAccount}
      onNavigateSettings={onNavigateSettings}
      onNavigateAgentSettings={onNavigateAgentSettings}
      onNavigateAssets={onNavigateAssets}
      onNavigateBotStore={onNavigateBotStore}
      onNavigateConnectors={onNavigateConnectors}
      onNavigateSchedules={noop}
      onNavigateVault={noop}
      onOpenNewWindow={onOpenNewWindow}
      onNavigateUsage={onNavigateUsage}
      onNavigateFeedback={onNavigateFeedback}
      onNavigatePullRequests={noop}
      onNavigateIssues={noop}
    />,
  );

  expect(screen.container.querySelector("[data-botvis-more-signin-card]")).toBeNull();
  request.resolve(jsonResponse({}, 503));
  await expect.element(screen.getByText("Unavailable")).toBeVisible();
  expect(screen.container.querySelector("[data-botvis-more-signin-card]")).toBeNull();
  fetchHandler = () => jsonResponse(accountPayload);
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await expect.element(screen.getByText("YangKui")).toBeVisible();
  await expect.element(screen.getByText("Available credits")).toBeVisible();
  await expect.element(screen.getByText("2,450")).toBeVisible();

  await expect.element(screen.getByText("Claude, Codex & APIs")).toBeVisible();
  expect(screen.container.textContent).not.toContain("GetToken");
  expect(screen.container.textContent).not.toContain("Ontology & Memory");

  const botStoreButton = screen.container.querySelector('[data-track="sidebar.more.bot_store"]');
  const modelSetupButton = screen.container.querySelector(
    '[data-track="sidebar.more.agent_settings"]',
  );
  expect(botStoreButton).not.toBeNull();
  expect(modelSetupButton).not.toBeNull();
  expect(
    Boolean(
      botStoreButton!.compareDocumentPosition(modelSetupButton!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ),
  ).toBe(true);

  await userEvent.click(screen.getByText("Model Setup"));
  expect(onNavigateAgentSettings).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);

  await userEvent.click(screen.getByText("Data Hub"));
  expect(onNavigateAssets).toHaveBeenCalledTimes(1);

  await userEvent.click(screen.getByText("Bot Store"));
  expect(onNavigateBotStore).toHaveBeenCalledTimes(1);

  await userEvent.click(screen.getByText("Usage"));
  expect(onNavigateUsage).toHaveBeenCalledTimes(1);

  await userEvent.click(screen.getByText("Connectors"));
  expect(onNavigateConnectors).toHaveBeenCalledTimes(1);
  expect(onNavigateAccount).toHaveBeenCalledTimes(0);

  await userEvent.click(screen.getByText("Settings"));
  expect(onNavigateSettings).toHaveBeenCalledTimes(1);

  await userEvent.click(screen.getByTestId("sidebar-more-new-window"));
  expect(onOpenNewWindow).toHaveBeenCalledTimes(1);

  expect(screen.container.querySelector('[data-testid="sidebar-more-feedback-badge"]')).toBeNull();
  setSidebarFeedbackUnreadCount(2);
  await expect.element(screen.getByTestId("sidebar-more-feedback-badge")).toHaveTextContent("2");
  setSidebarFeedbackUnreadCount(0);
  await expect.element(screen.getByTestId("sidebar-more-feedback-badge")).not.toBeInTheDocument();

  await userEvent.click(screen.getByText("Feedback & Support"));
  expect(onNavigateFeedback).toHaveBeenCalledTimes(1);

  await userEvent.click(screen.getByText("YangKui"));
  expect(onNavigateAccount).toHaveBeenCalledTimes(1);
});

it("recovers missing cached wallet and periodically refreshes available credits while open", async () => {
  let refreshCount = 0;
  setup((url) => {
    if (url.endsWith(BOTVIS_ACCOUNT_STATE_PATH)) {
      return jsonResponse({
        account: {
          connected: true,
          authType: "desktop_oauth",
          user: { id: "usr_1", name: "YangKui", email: "yk@botvis.dev", avatarUrl: null },
          wallet: null,
          rechargeUrl: "https://botvis.dev/credits",
        },
      });
    }
    if (url.endsWith(BOTVIS_ACCOUNT_WALLET_REFRESH_PATH)) {
      refreshCount += 1;
      const balanceCredits = refreshCount === 1 ? 500 : refreshCount === 2 ? 488 : 472;
      return jsonResponse({
        account: {
          connected: true,
          authType: "desktop_oauth",
          user: { id: "usr_1", name: "YangKui", email: "yk@botvis.dev", avatarUrl: null },
          wallet: { balanceCredits },
          rechargeUrl: "https://botvis.dev/credits",
        },
      });
    }
    return new Response("not found", { status: 404 });
  });

  const noop = vi.fn();
  using _timers = fakeTimers();

  await using screen = await render(
    <BotvisSidebarMoreMenu
      close={noop}
      pullRequestsSupported={false}
      issuesSupported={false}
      onNavigateAccount={noop}
      onNavigateSettings={noop}
      onNavigateAgentSettings={noop}
      onNavigateAssets={noop}
      onNavigateBotStore={noop}
      onNavigateConnectors={noop}
      onNavigateSchedules={noop}
      onNavigateVault={noop}
      onNavigateUsage={noop}
      onNavigatePullRequests={noop}
      onNavigateIssues={noop}
    />,
  );

  // Recovers immediately from wallet: null via live wallet refresh.
  await expect.element(screen.getByText("500")).toBeVisible();

  // Periodic interval refreshes live balance automatically.
  await vi.advanceTimersByTimeAsync(BOTVIS_BALANCE_POLL_INTERVAL_MS);
  await expect.element(screen.getByText("488")).toBeVisible();

  // Manual refresh button forces an immediate sync without navigating away.
  await userEvent.click(screen.getByRole("button", { name: "Refresh credits" }));
  await expect.element(screen.getByText("472")).toBeVisible();
  expect(noop).not.toHaveBeenCalled();
});

it("renders real OAuth avatar with no-referrer policy and falls back to initial on image error", async () => {
  const avatarUrl =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='32' height='32'%3E%3Crect width='32' height='32' fill='%23e54826'/%3E%3C/svg%3E";
  setup(() =>
    jsonResponse({
      account: {
        connected: true,
        authType: "desktop_oauth",
        user: { id: "usr_wx", name: "欧阳葵", email: null, avatarUrl },
        wallet: { balanceCredits: 500 },
        rechargeUrl: "https://botvis.dev/credits",
      },
    }),
  );

  const noop = vi.fn();
  await using screen = await render(
    <BotvisSidebarMoreMenu
      close={noop}
      pullRequestsSupported={false}
      issuesSupported={false}
      onNavigateAccount={noop}
      onNavigateSettings={noop}
      onNavigateAgentSettings={noop}
      onNavigateAssets={noop}
      onNavigateBotStore={noop}
      onNavigateConnectors={noop}
      onNavigateSchedules={noop}
      onNavigateVault={noop}
      onNavigateUsage={noop}
      onNavigatePullRequests={noop}
      onNavigateIssues={noop}
    />,
  );

  const img = screen.getByRole("img", { name: "欧阳葵" });
  await expect.element(img).toBeVisible();
  expect(img.element().getAttribute("referrerpolicy")).toBe("no-referrer");
  expect(img.element().getAttribute("src")).toBe(avatarUrl);

  img.element().dispatchEvent(new Event("error"));
  await expect.element(screen.getByText("欧")).toBeVisible();
});

it("surfaces sign-in prompt, recent sessions, and environments without a redundant view switcher", async () => {
  setup(() =>
    jsonResponse({
      account: {
        connected: false,
        authType: null,
        user: null,
        wallet: null,
        rechargeUrl: "https://botvis.dev/credits",
      },
    }),
  );

  const close = vi.fn();
  const onOpenRecentSessions = vi.fn();
  const onNavigateEnvironments = vi.fn();
  const onSignIn = vi.fn();
  const noop = vi.fn();

  await using screen = await render(
    <BotvisSidebarMoreMenu
      close={close}
      pullRequestsSupported={false}
      issuesSupported={false}
      showRecentSessionsEntry
      showHostSwitcherEntry
      onOpenRecentSessions={onOpenRecentSessions}
      onNavigateEnvironments={onNavigateEnvironments}
      onNavigateAccount={noop}
      onSignIn={onSignIn}
      onNavigateSettings={noop}
      onNavigateAgentSettings={noop}
      onNavigateAssets={noop}
      onNavigateBotStore={noop}
      onNavigateConnectors={noop}
      onNavigateSchedules={noop}
      onNavigateVault={noop}
      onNavigateUsage={noop}
      onNavigatePullRequests={noop}
      onNavigateIssues={noop}
    />,
  );

  await expect.element(screen.getByText("Not signed in")).toBeVisible();
  await expect.element(screen.getByText("Get 500 free credits")).toBeVisible();
  await userEvent.click(screen.getByText("Sign in & claim"));
  expect(onSignIn).toHaveBeenCalledTimes(1);
  expect(noop).not.toHaveBeenCalled();

  expect(screen.container.querySelector("[data-botvis-more-views]")).toBeNull();

  await userEvent.click(screen.getByTestId("sidebar-more-recent-sessions"));
  expect(onOpenRecentSessions).toHaveBeenCalledTimes(1);

  await userEvent.click(screen.getByTestId("sidebar-more-environments"));
  expect(onNavigateEnvironments).toHaveBeenCalledTimes(1);

  expect(screen.container.querySelector('[data-testid="sidebar-more-new-window"]')).toBeNull();
});
