import type {
  BotvisAccountState,
  BotvisOfficialClaudeStatus,
  BotvisOfficialCodexStatus,
  BotvisOnboardingState,
  BotvisWechatQrStartResponse,
} from "@botvis/contracts";
import type { BotvisLocale } from "../i18n.ts";

export type OnboardingModalStep = "welcome" | "authorizing" | "success_setup";

export type WechatQrCardPhase = "loading" | "ready" | "completing" | "expired" | "error";

export type ZeroSdkLoginMethodId = "wechat" | "phone" | "google";

export interface ZeroSdkLoginMethodOption {
  readonly id: ZeroSdkLoginMethodId;
  readonly primary: boolean;
  readonly labelEn: string;
  readonly labelZh: string;
  readonly sublabelEn: string;
  readonly sublabelZh: string;
}

export const ONBOARDING_SKIPPED_STORAGE_KEY = "botvis:welcome-onboarding:skipped:v1";

export function readLocalOnboardingSkipped(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(ONBOARDING_SKIPPED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeLocalOnboardingSkipped(skipped: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (skipped) {
      window.localStorage.setItem(ONBOARDING_SKIPPED_STORAGE_KEY, "1");
    } else {
      window.localStorage.removeItem(ONBOARDING_SKIPPED_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

/**
 * Determines whether the Welcome Onboarding Modal should auto-open on first launch.
 * Non-blocking: only auto-opens when the user is NOT signed in AND onboarding has
 * never been skipped or completed (either server-side or in local storage).
 */
export function shouldAutoOpenWelcomeOnboarding(input: {
  readonly account: BotvisAccountState | null;
  readonly onboarding: BotvisOnboardingState | null;
  readonly dismissedInSession: boolean;
  readonly skippedInLocalStorage?: boolean | undefined;
}): boolean {
  if (input.dismissedInSession) return false;
  if (!input.account || input.account.connected) return false;
  if (input.skippedInLocalStorage) return false;
  if (!input.onboarding) return false;
  return input.onboarding.status === "unseen";
}

/**
 * Returns Zero-SDK login methods ordered by user locale:
 * - Chinese (`zh`): WeChat QR + Phone SMS primary, Google secondary
 * - English (`en`): Google primary, WeChat QR + Phone SMS secondary
 */
export function resolveZeroSdkLoginMethods(
  locale: BotvisLocale,
): ReadonlyArray<ZeroSdkLoginMethodOption> {
  const wechat: ZeroSdkLoginMethodOption = {
    id: "wechat",
    primary: locale === "zh",
    labelEn: "WeChat QR",
    labelZh: "微信扫码登录",
    sublabelEn: "Scan with WeChat",
    sublabelZh: "推荐 · 扫码即领 500 积分",
  };
  const phone: ZeroSdkLoginMethodOption = {
    id: "phone",
    primary: locale === "zh",
    labelEn: "Phone SMS",
    labelZh: "手机号验证码登录",
    sublabelEn: "One-time SMS code",
    sublabelZh: "免密码短信快捷登录",
  };
  const google: ZeroSdkLoginMethodOption = {
    id: "google",
    primary: locale !== "zh",
    labelEn: "Continue with Google",
    labelZh: "使用 Google 账号登录",
    sublabelEn: "Recommended · Instant 500 credits",
    sublabelZh: "海外账号快捷登录",
  };

  return locale === "zh" ? [wechat, phone, google] : [google, wechat, phone];
}

export function resolveOnboardingStep(input: {
  readonly accountConnected: boolean;
  readonly authorizing: boolean;
}): OnboardingModalStep {
  if (input.accountConnected) {
    return "success_setup";
  }
  if (input.authorizing) {
    return "authorizing";
  }
  return "welcome";
}

export function computeCodexInstallProgressPercent(
  downloadedBytes: number,
  totalBytes: number | null,
): number | null {
  if (totalBytes === null || !Number.isFinite(totalBytes) || totalBytes <= 0) {
    return null;
  }
  const ratio = Math.max(0, Math.min(1, downloadedBytes / totalBytes));
  return Math.round(ratio * 100);
}

export function formatByteProgress(downloadedBytes: number, totalBytes: number | null): string {
  const toMb = (bytes: number) => `${(Math.max(0, bytes) / (1024 * 1024)).toFixed(1)} MB`;
  if (totalBytes !== null && totalBytes > 0) {
    return `${toMb(downloadedBytes)} / ${toMb(totalBytes)}`;
  }
  return downloadedBytes > 0 ? toMb(downloadedBytes) : "0.0 MB";
}

export function isCodexInstallInProgress(status: BotvisOfficialCodexStatus | null): boolean {
  if (!status) return false;
  return (
    status.installPhase === "downloading" ||
    status.installPhase === "extracting" ||
    status.installPhase === "verifying"
  );
}

export function isClaudeInstallInProgress(status: BotvisOfficialClaudeStatus | null): boolean {
  if (!status) return false;
  return (
    status.installPhase === "downloading" ||
    status.installPhase === "extracting" ||
    status.installPhase === "verifying"
  );
}

export function extractWechatQrAllowedOrigins(
  session: Pick<BotvisWechatQrStartResponse, "qrIframeUrl" | "allowedOrigins">,
): Set<string> {
  const origins = new Set<string>();
  for (const raw of session.allowedOrigins ?? []) {
    try {
      origins.add(new URL(raw).origin);
    } catch {
      // Ignore invalid origin entry.
    }
  }
  try {
    const qrUrl = new URL(session.qrIframeUrl);
    const redirectUri = qrUrl.searchParams.get("redirect_uri");
    if (redirectUri) {
      origins.add(new URL(redirectUri).origin);
    }
  } catch {
    // Ignore malformed qrIframeUrl.
  }
  return origins;
}

export type ParsedWechatQrPostMessage =
  | { readonly kind: "success"; readonly loginToken: string | null }
  | { readonly kind: "error"; readonly message: string }
  | null;

export function parseWechatQrPostMessage(
  event: { readonly origin: string; readonly data: unknown },
  options: { readonly allowedOrigins: ReadonlySet<string>; readonly attemptId: string },
): ParsedWechatQrPostMessage {
  if (!event.origin || !options.allowedOrigins.has(event.origin)) {
    return null;
  }
  if (!event.data || typeof event.data !== "object" || Array.isArray(event.data)) {
    return null;
  }
  const data = event.data as Record<string, unknown>;
  if (typeof data.type !== "string") {
    return null;
  }
  if (
    typeof data.attemptId === "string" &&
    data.attemptId.trim() &&
    data.attemptId !== options.attemptId
  ) {
    return null;
  }
  if (data.type === "LOGIN_SUCCESS") {
    const rawToken =
      typeof data.loginToken === "string"
        ? data.loginToken.trim()
        : typeof data.token === "string"
          ? data.token.trim()
          : "";
    return { kind: "success", loginToken: rawToken || null };
  }
  if (data.type === "LOGIN_ERROR") {
    const rawMsg =
      typeof data.message === "string" && data.message.trim()
        ? data.message.trim()
        : typeof data.error === "string" && data.error.trim()
          ? data.error.trim()
          : "微信扫码登录未完成，请重试";
    return { kind: "error", message: rawMsg };
  }
  return null;
}
