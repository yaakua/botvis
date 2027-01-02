import { describe, expect, it } from "vite-plus/test";
import type { BotvisAccountState, BotvisOnboardingState } from "@botvis/contracts";
import {
  computeCodexInstallProgressPercent,
  extractWechatQrAllowedOrigins,
  formatByteProgress,
  parseWechatQrPostMessage,
  resolveOnboardingStep,
  resolveZeroSdkLoginMethods,
  shouldAutoOpenWelcomeOnboarding,
} from "./WelcomeOnboardingModal.logic.ts";

const disconnectedAccount: BotvisAccountState = {
  connected: false,
  authType: null,
  webUrl: "https://botvis.dev",
  gatewayUrl: "https://gateway.botvis.dev",
  sessionId: null,
  expiresAt: null,
  user: null,
  wallet: null,
  lastSyncedAt: null,
  lastError: null,
  rechargeUrl: "https://botvis.dev/credits",
  sessionsManageUrl: "https://botvis.dev/account",
};

const unseenOnboarding: BotvisOnboardingState = {
  status: "unseen",
  skippedAt: null,
  completedAt: null,
  trialBonusClaimed: false,
  trialBonusCredits: 500,
  trialBonusValidityDays: 30,
  codexAutoSetupDone: false,
};

describe("WelcomeOnboardingModal non-blocking state machine", () => {
  it("auto-opens only on first launch when not signed in and not skipped", () => {
    expect(
      shouldAutoOpenWelcomeOnboarding({
        account: disconnectedAccount,
        onboarding: unseenOnboarding,
        dismissedInSession: false,
        skippedInLocalStorage: false,
      }),
    ).toBe(true);

    // Never blocks once skipped server-side
    expect(
      shouldAutoOpenWelcomeOnboarding({
        account: disconnectedAccount,
        onboarding: { ...unseenOnboarding, status: "skipped", skippedAt: "2026-12-23T00:00:00Z" },
        dismissedInSession: false,
        skippedInLocalStorage: false,
      }),
    ).toBe(false);

    // Never blocks once skipped locally or dismissed in session
    expect(
      shouldAutoOpenWelcomeOnboarding({
        account: disconnectedAccount,
        onboarding: unseenOnboarding,
        dismissedInSession: true,
        skippedInLocalStorage: false,
      }),
    ).toBe(false);
    expect(
      shouldAutoOpenWelcomeOnboarding({
        account: disconnectedAccount,
        onboarding: unseenOnboarding,
        dismissedInSession: false,
        skippedInLocalStorage: true,
      }),
    ).toBe(false);

    // Never auto-opens when already connected
    expect(
      shouldAutoOpenWelcomeOnboarding({
        account: { ...disconnectedAccount, connected: true },
        onboarding: unseenOnboarding,
        dismissedInSession: false,
        skippedInLocalStorage: false,
      }),
    ).toBe(false);
  });

  it("orders Zero-SDK login methods by locale (zh: WeChat + Phone primary; en: Google primary)", () => {
    const zhMethods = resolveZeroSdkLoginMethods("zh");
    expect(zhMethods.map((m) => m.id)).toEqual(["wechat", "phone", "google"]);
    expect(zhMethods.filter((m) => m.primary).map((m) => m.id)).toEqual(["wechat", "phone"]);

    const enMethods = resolveZeroSdkLoginMethods("en");
    expect(enMethods.map((m) => m.id)).toEqual(["google", "wechat", "phone"]);
    expect(enMethods.filter((m) => m.primary).map((m) => m.id)).toEqual(["google"]);
  });

  it("transitions onboarding steps cleanly and formats Codex install progress", () => {
    expect(
      resolveOnboardingStep({
        accountConnected: false,
        authorizing: false,
      }),
    ).toBe("welcome");
    expect(resolveOnboardingStep({ accountConnected: false, authorizing: true })).toBe(
      "authorizing",
    );
    expect(resolveOnboardingStep({ accountConnected: true, authorizing: false })).toBe(
      "success_setup",
    );

    expect(computeCodexInstallProgressPercent(50 * 1024 * 1024, 200 * 1024 * 1024)).toBe(25);
    expect(computeCodexInstallProgressPercent(100, null)).toBeNull();
    expect(formatByteProgress(52.4 * 1024 * 1024, 165.9 * 1024 * 1024)).toBe("52.4 MB / 165.9 MB");
  });

  it("extracts trusted WeChat QR postMessage origins and parses LOGIN_SUCCESS / LOGIN_ERROR safely", () => {
    const allowedOrigins = extractWechatQrAllowedOrigins({
      qrIframeUrl:
        "https://open.weixin.qq.com/connect/qrconnect?appid=wx1&redirect_uri=https%3A%2F%2Fpassport.yinziai.com%2Fcallback&state=abc",
      allowedOrigins: ["https://pay.imgto.link"],
    });
    expect([...allowedOrigins]).toEqual(
      expect.arrayContaining(["https://pay.imgto.link", "https://passport.yinziai.com"]),
    );

    // Rejects untrusted origin
    expect(
      parseWechatQrPostMessage(
        {
          origin: "https://evil.example.com",
          data: { type: "LOGIN_SUCCESS", attemptId: "att_1", loginToken: "tok_x" },
        },
        { allowedOrigins, attemptId: "att_1" },
      ),
    ).toBeNull();

    // Rejects mismatched attemptId
    expect(
      parseWechatQrPostMessage(
        {
          origin: "https://passport.yinziai.com",
          data: { type: "LOGIN_SUCCESS", attemptId: "att_other", loginToken: "tok_x" },
        },
        { allowedOrigins, attemptId: "att_1" },
      ),
    ).toBeNull();

    // Accepts valid LOGIN_SUCCESS from redirect_uri origin
    expect(
      parseWechatQrPostMessage(
        {
          origin: "https://passport.yinziai.com",
          data: { type: "LOGIN_SUCCESS", attemptId: "att_1", loginToken: "tok_ok" },
        },
        { allowedOrigins, attemptId: "att_1" },
      ),
    ).toEqual({ kind: "success", loginToken: "tok_ok" });

    // Accepts LOGIN_ERROR
    expect(
      parseWechatQrPostMessage(
        {
          origin: "https://pay.imgto.link",
          data: { type: "LOGIN_ERROR", message: "用户取消授权" },
        },
        { allowedOrigins, attemptId: "att_1" },
      ),
    ).toEqual({ kind: "error", message: "用户取消授权" });
  });
});
