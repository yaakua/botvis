import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import {
  __resetBotvisAccountBalanceStoreForTests,
  publishBotvisAccountBalance,
} from "~/state/botvisAccountBalance";
import { WelcomeOnboardingModal } from "../../../../../packages/botvis-web/src/components/WelcomeOnboardingModal";

const envId = EnvironmentId.make("env-welcome");
const api = { startWechatQrLogin: () => Promise.reject(new Error("offline")) };
const account = {
  connected: true,
  authType: "desktop_oauth" as const,
  user: { id: "user", name: "小林", email: null, avatarUrl: null },
  wallet: { balanceCredits: -4 },
  rechargeUrl: "https://botvis.dev/credits",
};

vi.mock("~/state/environments", () => ({
  useEnvironmentHttpBaseUrl: () => "http://localhost:3773/",
}));
vi.mock("~/state/environmentFetch", () => ({
  createEnvironmentFetch: () => async () => new Response(null, { status: 503 }),
}));
vi.mock("@botvis/web/context", () => ({
  bumpBotvisEventVersion: vi.fn(),
  closeBotvisWelcomeOnboarding: vi.fn(),
  openBotvisWelcomeOnboarding: vi.fn(),
  syncBotvisAccountSummary: vi.fn(),
  syncBotvisOnboardingState: vi.fn(),
  getBotvisStoreSnapshot: () => ({ activeEnvironmentId: envId }),
  useBotvisEnvironmentId: () => envId,
  useBotvisApi: () => api,
  useBotvisRefreshEffect: () => {},
  useBotvisStore: () => ({
    welcomeOnboardingOpen: true,
    accountSummary: account,
    onboardingState: { trialBonusCredits: 500 },
  }),
}));
vi.mock("@botvis/web/i18n", () => ({
  useBotvisLocale: () => "zh",
  useBotvisText: () => (_en: string, zh: string) => zh,
}));

it("keeps onboarding aligned with wallet updates and sign-out while open", async () => {
  __resetBotvisAccountBalanceStoreForTests();
  publishBotvisAccountBalance(envId, account);
  await using _screen = await render(<WelcomeOnboardingModal />);
  const modal = page.getByTestId("botvis-welcome-onboarding-modal");
  await expect.element(modal).toBeVisible();
  await expect.element(page.getByText("-4", { exact: true })).toBeVisible();
  expect(modal.element().textContent).not.toContain("500");
  publishBotvisAccountBalance(envId, { ...account, wallet: null });
  await expect.element(page.getByText("刷新积分")).toBeVisible();
  expect(modal.element().textContent).not.toContain("500");
  publishBotvisAccountBalance(envId, { ...account, connected: false, user: null, wallet: null });
  await expect.element(page.getByTestId("onboarding-skip-local-byok")).toBeVisible();
});
