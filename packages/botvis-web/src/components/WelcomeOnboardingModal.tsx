import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  CoinsIcon,
  CopyIcon,
  DownloadCloudIcon,
  ExternalLinkIcon,
  GiftIcon,
  KeyRoundIcon,
  Loader2Icon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  SparklesIcon,
  TerminalIcon,
} from "lucide-react";
import type {
  BotvisAccountState,
  BotvisOfficialClaudeStatus,
  BotvisOfficialCodexStatus,
  BotvisWechatQrStartResponse,
} from "@botvis/contracts";

import {
  getBotvisAccountBalanceSnapshot,
  useBotvisAccountBalance,
} from "~/state/botvisAccountBalance";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Dialog, DialogPopup } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";

import {
  bumpBotvisEventVersion,
  closeBotvisWelcomeOnboarding,
  getBotvisStoreSnapshot,
  openBotvisWelcomeOnboarding,
  syncBotvisAccountSummary,
  syncBotvisOnboardingState,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { closeReservedPopup, openExternalUrl, reserveBrowserPopup } from "../openExternalUrl.ts";
import { BotvisBrandMark } from "./BotvisBrandMark.tsx";
import {
  computeCodexInstallProgressPercent,
  extractWechatQrAllowedOrigins,
  formatByteProgress,
  isClaudeInstallInProgress,
  isCodexInstallInProgress,
  parseWechatQrPostMessage,
  readLocalOnboardingSkipped,
  resolveOnboardingStep,
  resolveZeroSdkLoginMethods,
  shouldAutoOpenWelcomeOnboarding,
  writeLocalOnboardingSkipped,
  type WechatQrCardPhase,
  type ZeroSdkLoginMethodId,
} from "./WelcomeOnboardingModal.logic.ts";

function WeChatGlyph({ className = "size-4" }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M9.5 4C5.36 4 2 6.82 2 10.3c0 1.97 1.07 3.73 2.75 4.88l-.69 2.34 2.48-1.29c.93.26 1.93.4 2.96.4.27 0 .54-.01.8-.04a5.5 5.5 0 0 1-.3-1.79c0-3.32 3.13-6 7-6 .33 0 .66.02.98.06C17.27 6.08 13.73 4 9.5 4Zm-2.65 4.7a1.05 1.05 0 1 1 0 2.1 1.05 1.05 0 0 1 0-2.1Zm5.2 0a1.05 1.05 0 1 1 0 2.1 1.05 1.05 0 0 1 0-2.1Z" />
      <path d="M16.5 9.8c-3.31 0-6 2.24-6 5s2.69 5 6 5c.85 0 1.66-.15 2.4-.41l2.03 1.05-.56-1.91C21.67 17.6 22.5 16.29 22.5 14.8c0-2.76-2.69-5-6-5Zm-2.1 3.75a.85.85 0 1 1 0 1.7.85.85 0 0 1 0-1.7Zm4.2 0a.85.85 0 1 1 0 1.7.85.85 0 0 1 0-1.7Z" />
    </svg>
  );
}

function GoogleGlyph({ className = "size-4" }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className}>
      <path
        fill="#4285F4"
        d="M21.805 12.23c0-.7-.063-1.37-.18-2.015H12v3.815h5.5a4.7 4.7 0 0 1-2.04 3.085v2.56h3.305c1.93-1.78 3.04-4.4 3.04-7.445Z"
      />
      <path
        fill="#34A853"
        d="M12 22c2.76 0 5.075-.915 6.765-2.475l-3.305-2.56c-.915.615-2.085.98-3.46.98-2.66 0-4.915-1.795-5.72-4.21H2.865v2.64A10.22 10.22 0 0 0 12 22Z"
      />
      <path
        fill="#FBBC05"
        d="M6.28 13.735a6.13 6.13 0 0 1 0-3.47v-2.64H2.865a10.22 10.22 0 0 0 0 8.75l3.415-2.64Z"
      />
      <path
        fill="#EA4335"
        d="M12 6.055c1.5 0 2.85.515 3.91 1.53l2.935-2.935C17.07 2.995 14.755 2 12 2a10.22 10.22 0 0 0-9.135 5.625l3.415 2.64c.805-2.415 3.06-4.21 5.72-4.21Z"
      />
    </svg>
  );
}

export function WelcomeOnboardingModal() {
  const environmentId = useBotvisEnvironmentId();
  const api = useBotvisApi(environmentId);
  const navigate = useNavigate();
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const { welcomeOnboardingOpen, onboardingState } = useBotvisStore();
  const {
    account: accountSummary,
    refreshing,
    loaded,
    refresh,
  } = useBotvisAccountBalance(environmentId, {
    enabled: welcomeOnboardingOpen,
    pollIntervalMs: 0,
  });

  const [dismissedInSession, setDismissedInSession] = useState(false);
  const [authorizingMethod, setAuthorizingMethod] = useState<ZeroSdkLoginMethodId | null>(null);
  const [pendingOAuthState, setPendingOAuthState] = useState<string | null>(null);
  const [pendingAuthorizeUrl, setPendingAuthorizeUrl] = useState<string | null>(null);
  const [copiedAuthorizeUrl, setCopiedAuthorizeUrl] = useState(false);
  const [manualCallbackUrl, setManualCallbackUrl] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [codexStatus, setCodexStatus] = useState<BotvisOfficialCodexStatus | null>(null);
  const [codexSetupMessage, setCodexSetupMessage] = useState<string | null>(null);
  const [codexBusy, setCodexBusy] = useState(false);
  const [claudeStatus, setClaudeStatus] = useState<BotvisOfficialClaudeStatus | null>(null);
  const [claudeSetupMessage, setClaudeSetupMessage] = useState<string | null>(null);
  const [claudeBusy, setClaudeBusy] = useState(false);
  const autoSetupTriggeredRef = useRef(false);

  // Direct inline WeChat QR state
  const [showInlineWechatQr, setShowInlineWechatQr] = useState(false);
  const [qrSession, setQrSession] = useState<BotvisWechatQrStartResponse | null>(null);
  const [qrPhase, setQrPhase] = useState<WechatQrCardPhase>("loading");
  const [qrError, setQrError] = useState<string | null>(null);
  const qrRequestIdRef = useRef(0);
  const iframeLoadCountRef = useRef(0);
  const completingAttemptRef = useRef<string | null>(null);
  const immediatePollTriggerRef = useRef<(() => void) | null>(null);

  const loadAccountAndOnboarding = useCallback(async () => {
    if (!environmentId) return;
    const previous = getBotvisAccountBalanceSnapshot(environmentId).account;
    try {
      const [acct, ob] = await Promise.all([
        api.getAccountState(),
        api.getOnboardingState().catch(() => null),
      ]);
      if (environmentId !== getBotvisStoreSnapshot().activeEnvironmentId) return;
      const latest = getBotvisAccountBalanceSnapshot(environmentId).account;
      if (latest === previous) {
        syncBotvisAccountSummary(acct, environmentId);
      } else if (latest?.connected !== acct.connected) {
        return;
      }
      if (ob) {
        syncBotvisOnboardingState(ob);
      }
      if (
        shouldAutoOpenWelcomeOnboarding({
          account: acct,
          onboarding: ob,
          dismissedInSession,
          skippedInLocalStorage: readLocalOnboardingSkipped(),
        })
      ) {
        openBotvisWelcomeOnboarding();
      }
    } catch {
      // Ignore while server is still booting.
    }
  }, [api, dismissedInSession, environmentId]);

  useBotvisRefreshEffect(loadAccountAndOnboarding);

  const runCodexAutoSetup = useCallback(
    async (options?: { readonly autoInstall?: boolean }) => {
      setCodexBusy(true);
      setErrorText(null);
      try {
        const res = await api.setupOfficialCodex({
          autoInstall: options?.autoInstall ?? true,
        });
        setCodexStatus(res.status);
        setCodexSetupMessage(res.message);
        if (res.status.officialInstanceConfigured) {
          const updatedOb = await api
            .updateOnboardingState({ status: "completed", codexAutoSetupDone: true })
            .catch(() => null);
          if (updatedOb) syncBotvisOnboardingState(updatedOb);
        }
      } catch (err) {
        setErrorText(err instanceof Error ? err.message : String(err));
      } finally {
        setCodexBusy(false);
      }
    },
    [api],
  );

  const runClaudeAutoSetup = useCallback(
    async (options?: { readonly autoInstall?: boolean }) => {
      setClaudeBusy(true);
      try {
        const res = await api.setupOfficialClaude({
          autoInstall: options?.autoInstall ?? true,
        });
        setClaudeStatus(res.status);
        setClaudeSetupMessage(res.message);
        if (res.status.officialInstanceConfigured) {
          const updatedOb = await api
            .updateOnboardingState({ status: "completed", claudeAutoSetupDone: true })
            .catch(() => null);
          if (updatedOb) syncBotvisOnboardingState(updatedOb);
        }
      } catch (err) {
        setClaudeSetupMessage(err instanceof Error ? err.message : String(err));
      } finally {
        setClaudeBusy(false);
      }
    },
    [api],
  );

  const handleLoginCompleted = useCallback(
    async (account: BotvisAccountState) => {
      syncBotvisAccountSummary(account, environmentId);
      if (environmentId !== getBotvisStoreSnapshot().activeEnvironmentId) return;
      writeLocalOnboardingSkipped(false);
      setPendingOAuthState(null);
      setPendingAuthorizeUrl(null);
      setCopiedAuthorizeUrl(false);
      setAuthorizingMethod(null);
      setQrSession(null);
      setShowInlineWechatQr(false);
      bumpBotvisEventVersion();
      const ob = await api.getOnboardingState().catch(() => null);
      if (ob) syncBotvisOnboardingState(ob);
      if (!autoSetupTriggeredRef.current) {
        autoSetupTriggeredRef.current = true;
        void runCodexAutoSetup({ autoInstall: true });
        void runClaudeAutoSetup({ autoInstall: true });
      }
    },
    [api, environmentId, runClaudeAutoSetup, runCodexAutoSetup],
  );

  const step = resolveOnboardingStep({
    accountConnected: Boolean(accountSummary?.connected),
    authorizing: pendingOAuthState !== null,
  });

  const shouldMountWechatQr =
    welcomeOnboardingOpen &&
    accountSummary?.connected === false &&
    step === "welcome" &&
    (locale === "zh" || showInlineWechatQr);

  const requestWechatQr = useCallback(async () => {
    const reqId = ++qrRequestIdRef.current;
    const isDark =
      typeof document !== "undefined" && document.documentElement.classList.contains("dark");
    const lang = locale === "zh" ? "zh-CN" : "en-US";
    iframeLoadCountRef.current = 0;
    completingAttemptRef.current = null;
    setQrPhase("loading");
    setQrError(null);
    setQrSession(null);
    try {
      const res = await api.startWechatQrLogin({
        locale: lang,
        colorScheme: isDark ? "dark" : "light",
      });
      if (qrRequestIdRef.current === reqId) {
        setQrSession(res);
        setQrPhase("ready");
      }
    } catch (err) {
      if (qrRequestIdRef.current === reqId) {
        setQrSession(null);
        setQrError(
          err instanceof Error
            ? err.message
            : locale === "zh"
              ? "二维码加载失败，请点击重试"
              : "Failed to load WeChat QR code",
        );
        setQrPhase("error");
      }
    }
  }, [api, locale]);

  // Auto-load WeChat QR directly inside the modal whenever welcome view is open in Chinese (or toggled in English)
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches live WeChat QR iframe session from backend on modal open
  useEffect(() => {
    if (!shouldMountWechatQr) return;
    const reqId = ++qrRequestIdRef.current;
    const isDark =
      typeof document !== "undefined" && document.documentElement.classList.contains("dark");
    const lang = locale === "zh" ? "zh-CN" : "en-US";
    iframeLoadCountRef.current = 0;
    completingAttemptRef.current = null;
    void api
      .startWechatQrLogin({
        locale: lang,
        colorScheme: isDark ? "dark" : "light",
      })
      .then((res) => {
        if (qrRequestIdRef.current === reqId) {
          setQrError(null);
          setQrSession(res);
          setQrPhase("ready");
        }
      })
      .catch((err) => {
        if (qrRequestIdRef.current === reqId) {
          setQrSession(null);
          setQrError(
            err instanceof Error
              ? err.message
              : locale === "zh"
                ? "二维码加载失败，请点击重试"
                : "Failed to load WeChat QR code",
          );
          setQrPhase("error");
        }
      });
    return () => {
      qrRequestIdRef.current += 1;
    };
  }, [api, locale, shouldMountWechatQr]);

  const activeQrAttemptId =
    shouldMountWechatQr && qrPhase === "ready" && qrSession ? qrSession.attemptId : null;

  // Listen to postMessage from the WeChat OAuth callback inside the iframe so we immediately replace
  // the raw callback page with a clean native completing view and finalize login without waiting for poll.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to cross-origin postMessage from WeChat login iframe
  useEffect(() => {
    if (!shouldMountWechatQr || !qrSession) return;

    const attemptId = qrSession.attemptId;
    const allowedOrigins = extractWechatQrAllowedOrigins(qrSession);
    let cancelled = false;

    const onMessage = (event: MessageEvent) => {
      if (cancelled) return;
      const parsed = parseWechatQrPostMessage(
        { origin: event.origin, data: event.data },
        { allowedOrigins, attemptId },
      );
      if (!parsed) return;

      if (parsed.kind === "error") {
        completingAttemptRef.current = null;
        setQrError(parsed.message);
        setQrSession(null);
        setQrPhase("error");
        return;
      }

      if (completingAttemptRef.current === attemptId) return;
      completingAttemptRef.current = attemptId;
      setQrPhase("completing");

      void api
        .completeWechatQrLogin({
          attemptId,
          loginToken: parsed.loginToken ?? undefined,
        })
        .then((res) => {
          if (cancelled) return;
          if (res.status === "success" && res.account) {
            void handleLoginCompleted(res.account);
          } else if (res.status === "expired") {
            completingAttemptRef.current = null;
            setQrPhase("expired");
          } else if (res.status === "failed") {
            completingAttemptRef.current = null;
            setQrError(res.error ?? "微信登录未完成，请刷新重试");
            setQrSession(null);
            setQrPhase("error");
          } else {
            // Still pending upstream; fall back to ready so polling finishes it.
            completingAttemptRef.current = null;
            setQrPhase("ready");
          }
        })
        .catch((err) => {
          if (cancelled) return;
          completingAttemptRef.current = null;
          setQrError(err instanceof Error ? err.message : "微信登录验证失败，请刷新重试");
          setQrSession(null);
          setQrPhase("error");
        });
    };

    window.addEventListener("message", onMessage);
    return () => {
      cancelled = true;
      window.removeEventListener("message", onMessage);
    };
  }, [api, handleLoginCompleted, qrSession, shouldMountWechatQr]);

  // Sequential polling (never overlapping in-flight requests) as a reliable fallback alongside postMessage.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls WeChat QR scan attempt sequentially until user scans or QR expires
  useEffect(() => {
    if (!activeQrAttemptId) return;
    let cancelled = false;
    let inFlight = false;
    let timerId: number | null = null;

    const runPoll = async () => {
      if (cancelled || inFlight || completingAttemptRef.current === activeQrAttemptId) return;
      inFlight = true;
      try {
        const res = await api.pollWechatQrLogin(activeQrAttemptId);
        if (cancelled) return;
        if (res.status === "success" && res.account) {
          completingAttemptRef.current = activeQrAttemptId;
          setQrPhase("completing");
          void handleLoginCompleted(res.account);
          return;
        }
        if (res.status === "expired") {
          setQrPhase("expired");
          return;
        }
        if (res.status === "failed") {
          setQrError(res.error ?? "微信登录未完成，请刷新重试");
          setQrSession(null);
          setQrPhase("error");
          return;
        }
      } catch {
        // Ignore transient network errors and retry on next cycle.
      } finally {
        inFlight = false;
      }

      if (!cancelled && completingAttemptRef.current !== activeQrAttemptId) {
        timerId = window.setTimeout(() => {
          void runPoll();
        }, 2000);
      }
    };

    immediatePollTriggerRef.current = () => {
      if (cancelled) return;
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      void runPoll();
    };

    timerId = window.setTimeout(() => {
      void runPoll();
    }, 2000);

    return () => {
      cancelled = true;
      immediatePollTriggerRef.current = null;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [activeQrAttemptId, api, handleLoginCompleted]);

  // Poll local loopback OAuth completion while authorizing via browser
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls local loopback OAuth completion until browser sign-in finishes
  useEffect(() => {
    if (!welcomeOnboardingOpen || !pendingOAuthState) return;
    const timer = window.setInterval(() => {
      void api
        .getAccountState()
        .then((fresh) => {
          if (!fresh.connected) return;
          void handleLoginCompleted(fresh);
        })
        .catch(() => {});
    }, 1500);
    return () => window.clearInterval(timer);
  }, [api, handleLoginCompleted, pendingOAuthState, welcomeOnboardingOpen]);

  // Poll Codex installation progress while installing, then finalize automatically
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls managed engine installation progress while download/extract/verify runs
  useEffect(() => {
    if (!welcomeOnboardingOpen || !isCodexInstallInProgress(codexStatus)) return;
    const timer = window.setInterval(() => {
      void api
        .getOfficialCodexStatus()
        .then((nextStatus) => {
          setCodexStatus(nextStatus);
          if (
            nextStatus.installPhase === "succeeded" ||
            (nextStatus.codexCliInstalled && !nextStatus.officialInstanceConfigured)
          ) {
            void runCodexAutoSetup({ autoInstall: false });
          }
        })
        .catch(() => {});
    }, 1200);
    return () => window.clearInterval(timer);
  }, [api, codexStatus, runCodexAutoSetup, welcomeOnboardingOpen]);

  // Poll Claude Code installation progress while installing, then finalize automatically
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls Claude Code native installation progress while download/verify/install runs
  useEffect(() => {
    if (!welcomeOnboardingOpen || !isClaudeInstallInProgress(claudeStatus)) return;
    const timer = window.setInterval(() => {
      void api
        .getOfficialClaudeStatus()
        .then((nextStatus) => {
          setClaudeStatus(nextStatus);
          if (
            nextStatus.installPhase === "succeeded" ||
            (nextStatus.claudeCliInstalled && !nextStatus.officialInstanceConfigured)
          ) {
            void runClaudeAutoSetup({ autoInstall: false });
          }
        })
        .catch(() => {});
    }, 1200);
    return () => window.clearInterval(timer);
  }, [api, claudeStatus, runClaudeAutoSetup, welcomeOnboardingOpen]);

  const handleStartLogin = async (method: ZeroSdkLoginMethodId) => {
    if (method === "wechat" && locale !== "zh") {
      setShowInlineWechatQr(true);
      return;
    }
    setBusyAction(`login-${method}`);
    setErrorText(null);
    const pendingWindow = reserveBrowserPopup();
    try {
      const started = await api.startDesktopOAuth({
        locale: locale === "zh" ? "zh-CN" : "en-US",
        preferredMethod: method,
      });
      setAuthorizingMethod(method);
      setPendingOAuthState(started.state);
      setPendingAuthorizeUrl(started.authorizeUrl);
      setCopiedAuthorizeUrl(false);
      const opened = await openExternalUrl(started.authorizeUrl, { pendingWindow });
      if (!opened) {
        setErrorText(
          t(
            'Could not open your browser automatically. Click "Open in browser" below or copy the login link.',
            "未能自动拉起浏览器，请点击下方「重新打开浏览器」或复制登录链接到浏览器中打开。",
          ),
        );
      }
    } catch (err) {
      closeReservedPopup(pendingWindow);
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleReopenAuthorizeUrl = async () => {
    if (!pendingAuthorizeUrl) return;
    setErrorText(null);
    const opened = await openExternalUrl(pendingAuthorizeUrl);
    if (!opened) {
      setErrorText(
        t(
          "Unable to open your browser automatically. Copy the login link below and open it in your browser.",
          "仍未能自动打开浏览器，请复制下方登录链接手动粘贴到浏览器打开。",
        ),
      );
    }
  };

  const handleCopyAuthorizeUrl = async () => {
    if (!pendingAuthorizeUrl) return;
    try {
      await navigator.clipboard.writeText(pendingAuthorizeUrl);
      setCopiedAuthorizeUrl(true);
      window.setTimeout(() => setCopiedAuthorizeUrl(false), 2000);
    } catch {
      setErrorText(
        t(
          "Could not copy to clipboard automatically.",
          "未能自动复制到剪贴板，请点击「重新打开浏览器」重试。",
        ),
      );
    }
  };

  const handleManualCallbackComplete = async () => {
    if (!manualCallbackUrl.trim()) return;
    setBusyAction("oauth-manual");
    setErrorText(null);
    try {
      const account: BotvisAccountState = await api.completeDesktopOAuth({
        callbackUrl: manualCallbackUrl.trim(),
      });
      setManualCallbackUrl("");
      await handleLoginCompleted(account);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSkipForNow = async () => {
    setDismissedInSession(true);
    writeLocalOnboardingSkipped(true);
    setPendingOAuthState(null);
    setPendingAuthorizeUrl(null);
    setCopiedAuthorizeUrl(false);
    setAuthorizingMethod(null);
    setQrSession(null);
    setShowInlineWechatQr(false);
    closeBotvisWelcomeOnboarding();
    try {
      const updated = await api.updateOnboardingState({ status: "skipped" });
      syncBotvisOnboardingState(updated);
    } catch {
      // Local storage mirror already prevents repeated interruption.
    }
  };

  const handleStartChatting = () => {
    setDismissedInSession(true);
    closeBotvisWelcomeOnboarding();
    void navigate({ to: "/$", params: { _splat: "botvis" } });
  };

  const loginMethods = resolveZeroSdkLoginMethods(locale);
  const featuredMethod = loginMethods[0]!;
  const otherMethods = loginMethods.slice(1);
  const trialCredits = onboardingState?.trialBonusCredits ?? 500;
  const currentBalance = accountSummary?.wallet?.balanceCredits ?? null;
  const installPercent = codexStatus
    ? computeCodexInstallProgressPercent(
        codexStatus.installDownloadedBytes,
        codexStatus.installTotalBytes,
      )
    : null;
  const isInstalling = isCodexInstallInProgress(codexStatus);
  const claudeInstallPercent = claudeStatus
    ? computeCodexInstallProgressPercent(
        claudeStatus.installDownloadedBytes,
        claudeStatus.installTotalBytes,
      )
    : null;
  const isClaudeInstalling = isClaudeInstallInProgress(claudeStatus);

  const renderMethodIcon = (id: ZeroSdkLoginMethodId, featured = false) => {
    switch (id) {
      case "wechat":
        return (
          <WeChatGlyph className={featured ? "size-4.5 text-white" : "size-4 text-[#07C160]"} />
        );
      case "phone":
        return <SmartphoneIcon className="size-4 text-muted-foreground" />;
      case "google":
        return featured ? (
          <span className="inline-flex size-5 items-center justify-center rounded-sm bg-white">
            <GoogleGlyph className="size-3.5" />
          </span>
        ) : (
          <GoogleGlyph className="size-4" />
        );
    }
  };

  const wechatQrCard = (
    <div
      data-testid="onboarding-wechat-qr-panel"
      className="flex flex-col items-center justify-between rounded-2xl border border-border/80 bg-background p-4 shadow-xs"
    >
      <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
        <WeChatGlyph className="size-4 text-[#07C160]" />
        <span>{t("Scan with WeChat", "微信扫码直接登录")}</span>
      </div>

      <div
        className={`relative mt-2.5 flex h-[216px] w-[216px] items-center justify-center overflow-hidden rounded-xl border border-border/65 ${
          qrPhase === "ready" ? "bg-white" : "bg-muted/25"
        }`}
      >
        {qrPhase === "loading" ? (
          <div className="flex flex-col items-center gap-2 text-xs text-muted-foreground">
            <Loader2Icon className="size-5 animate-spin text-muted-foreground" />
            <span>{t("Loading QR code...", "正在加载二维码...")}</span>
          </div>
        ) : qrPhase === "completing" ? (
          <div
            data-testid="onboarding-wechat-qr-completing"
            className="flex flex-col items-center gap-2.5 px-4 text-center"
          >
            <div className="flex size-11 items-center justify-center rounded-full bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2Icon className="size-6" />
            </div>
            <div className="space-y-1">
              <div className="text-[13px] font-semibold text-foreground">
                {t("Scan confirmed", "扫码成功")}
              </div>
              <div className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <Loader2Icon className="size-3 animate-spin" />
                <span>{t("Syncing your account...", "正在同步账号与积分...")}</span>
              </div>
            </div>
          </div>
        ) : qrPhase === "ready" && qrSession ? (
          <iframe
            src={qrSession.qrIframeUrl}
            title={t("WeChat QR Login", "微信扫码登录")}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            allow="local-network-access; loopback-network"
            scrolling="no"
            onLoad={() => {
              iframeLoadCountRef.current += 1;
              if (iframeLoadCountRef.current >= 2) {
                immediatePollTriggerRef.current?.();
              }
            }}
            className="h-[212px] w-[212px] overflow-hidden border-0 bg-transparent"
          />
        ) : qrPhase === "expired" ? (
          <div
            data-testid="onboarding-wechat-qr-expired"
            className="flex flex-col items-center gap-2.5 px-4 text-center"
          >
            <div className="flex size-10 items-center justify-center rounded-full border border-border/75 bg-background text-muted-foreground shadow-xs">
              <RefreshCwIcon className="size-4" />
            </div>
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-foreground">
                {t("QR code expired", "二维码已过期")}
              </div>
              <p className="text-[11px] text-muted-foreground">
                {t("Click below to get a new one", "点击下方按钮重新获取")}
              </p>
            </div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void requestWechatQr()}
              className="mt-0.5 gap-1.5 rounded-lg px-3"
            >
              <RefreshCwIcon className="size-3" />
              <span>{t("Refresh QR", "刷新二维码")}</span>
            </Button>
          </div>
        ) : (
          <div
            data-testid="onboarding-wechat-qr-error"
            className="flex flex-col items-center gap-2.5 px-4 text-center"
          >
            <span className="text-[11px] leading-relaxed text-muted-foreground">
              {qrError ?? t("Unable to load QR code right now", "暂时无法加载二维码")}
            </span>
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => void requestWechatQr()}
              >
                <RefreshCwIcon className="size-3" />
                <span>{t("Retry", "重试")}</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busyAction !== null}
                onClick={() => void handleStartLogin("wechat")}
              >
                <ExternalLinkIcon className="size-3" />
                <span>{t("Browser", "网页登录")}</span>
              </Button>
            </div>
          </div>
        )}
      </div>

      <div className="mt-3 flex flex-col items-center gap-1 text-center">
        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
          {qrPhase === "completing"
            ? t("Completing secure sign-in...", "正在安全登录并同步积分...")
            : t("Scan to get 500 permanent credits", "打开微信扫一扫 · 领 500 永久积分")}
        </span>
        {locale !== "zh" ? (
          <button
            type="button"
            onClick={() => setShowInlineWechatQr(false)}
            className="mt-1 cursor-pointer text-[11px] text-muted-foreground hover:text-foreground"
          >
            {t("Back to sign-in options", "返回其他登录方式")}
          </button>
        ) : null}
      </div>
    </div>
  );

  if (!accountSummary) {
    return (
      <Dialog
        open={welcomeOnboardingOpen}
        onOpenChange={(open) => {
          if (!open) closeBotvisWelcomeOnboarding();
        }}
      >
        <DialogPopup className="max-w-sm p-6">
          <div className="flex items-center gap-3 pr-6 text-sm">
            <BotvisBrandMark size="sm" />
            <span role="status">
              {environmentId && !loaded
                ? t("Syncing your account...", "正在同步账号…")
                : t("Account unavailable", "暂时无法获取账号信息")}
            </span>
            {environmentId && loaded ? (
              <Button size="sm" variant="outline" onClick={() => void refresh()}>
                {t("Retry", "重试")}
              </Button>
            ) : null}
          </div>
        </DialogPopup>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={welcomeOnboardingOpen}
      onOpenChange={(open) => {
        if (!open) {
          if (step === "success_setup") {
            setDismissedInSession(true);
            closeBotvisWelcomeOnboarding();
          } else {
            void handleSkipForNow();
          }
        }
      }}
    >
      <DialogPopup
        className={`${
          step === "welcome" && locale === "zh" ? "max-w-2xl" : "max-w-xl"
        } overflow-y-auto border-border/80 p-0 shadow-sm`}
        data-testid="botvis-welcome-onboarding-modal"
      >
        {/* Top Header */}
        <div className="relative border-b border-border/70 bg-background px-6 pt-5 pb-4 pr-12">
          <div className="flex items-center gap-2">
            <BotvisBrandMark size="sm" />
            {step === "success_setup" ? (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <CheckCircle2Icon className="size-3.5" />
                {t("Signed in", "已登录")}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-primary/25 bg-primary/8 px-2 py-0.5 text-[11px] font-medium tabular-nums text-primary">
                <GiftIcon className="size-3.5 shrink-0" />
                {t(
                  `Free ${trialCredits} Credits (¥5 value · Never expires)`,
                  `登录即赠 ${trialCredits} 体验积分（价值 ¥5 · 永久有效）`,
                )}
              </span>
            )}
          </div>

          <h2 className="mt-3 text-lg font-semibold tracking-tight break-words text-foreground">
            {step === "success_setup"
              ? accountSummary.user?.name
                ? t(
                    `Welcome back, ${accountSummary.user.name}!`,
                    `欢迎回来，${accountSummary.user.name}！`,
                  )
                : t("Welcome back!", "欢迎回来！")
              : t(
                  "Sign in to Claim 500 Permanent Credits",
                  "登录 Botvis，免费领 500 体验积分直接开始",
                )}
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {step === "success_setup"
              ? t(
                  "Use credits for AI chat, image and video generation, voice cloning, text-to-speech, and short-video extraction.",
                  "积分可用于智能对话、生图、生视频、语音克隆、文本转语音与短视频提取。",
                )
              : t(
                  "Use credits for AI chat, image & video tools, and voice synthesis. Sign-in is optional: you can always connect your own agents and APIs.",
                  "登录后即可一站使用智能对话、生图、生视频、语音克隆与短视频提取；登录并非强制，也可直接使用自有智能体与第三方 API。",
                )}
          </p>
        </div>

        <div className="space-y-4 px-6 py-4">
          {errorText ? (
            <div className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground">
              {errorText}
            </div>
          ) : null}

          {step === "welcome" ? (
            <>
              {locale === "zh" ? (
                /* Chinese Default: Direct inline WeChat QR code on the right + flat divided benefits list & other methods on the left */
                <div className="grid gap-4 sm:grid-cols-[1fr_252px] sm:items-stretch">
                  <div className="flex flex-col justify-between gap-4">
                    <div className="divide-y divide-border/60 rounded-xl border border-border/75 bg-card">
                      <div className="flex items-start gap-3 px-4 py-3">
                        <CoinsIcon className="mt-0.5 size-4 shrink-0 text-primary" />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-foreground">
                            赠 500 体验积分（价值 ¥5 · 永久有效）
                          </div>
                          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                            可用于智能对话、生图、生视频、语音克隆、文本转语音与短视频提取。
                          </p>
                        </div>
                      </div>

                      <div className="flex items-start gap-3 px-4 py-3">
                        <TerminalIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-foreground">
                            零配置 · 电脑与网页同步
                          </div>
                          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                            扫码自动备好官方智能引擎，余额在电脑与网页实时同步。
                          </p>
                        </div>
                      </div>

                      <div className="flex items-start gap-3 px-4 py-3">
                        <KeyRoundIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-foreground">
                            非强制登录 · 支持自有智能体与第三方 API
                          </div>
                          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                            不登录也能正常使用，自由接入本地智能体与自有 API。
                          </p>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="text-xs text-muted-foreground">其他登录方式</div>
                      <div className="grid grid-cols-2 gap-2">
                        {otherMethods.map((method) => (
                          <button
                            key={method.id}
                            type="button"
                            disabled={busyAction !== null}
                            data-testid={`onboarding-login-${method.id}`}
                            onClick={() => void handleStartLogin(method.id)}
                            className="flex h-9 cursor-pointer items-center justify-center gap-2 rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted/60 disabled:pointer-events-none disabled:opacity-60"
                          >
                            {busyAction === `login-${method.id}` ? (
                              <Loader2Icon className="size-3.5 animate-spin text-muted-foreground" />
                            ) : (
                              renderMethodIcon(method.id, false)
                            )}
                            <span>{method.id === "phone" ? "手机号验证码" : "Google 账号"}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {wechatQrCard}
                </div>
              ) : showInlineWechatQr ? (
                <div className="flex justify-center py-1">{wechatQrCard}</div>
              ) : (
                /* English Default: Clean divided benefit list + primary CTA + secondary methods */
                <>
                  <div className="divide-y divide-border/60 rounded-xl border border-border/75 bg-card">
                    <div className="flex items-start gap-3 px-4 py-3">
                      <CoinsIcon className="mt-0.5 size-4 shrink-0 text-primary" />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-foreground">
                          500 Permanent Credits
                        </div>
                        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                          Worth ¥5, never expires. Ready for AI chat, image & video generation,
                          voice cloning, TTS, and video extraction.
                        </p>
                      </div>
                    </div>

                    <div className="flex items-start gap-3 px-4 py-3">
                      <TerminalIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-foreground">
                          Zero Setup, App & Web Synced
                        </div>
                        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                          Prepares the official AI engine automatically and syncs one balance across
                          desktop and web.
                        </p>
                      </div>
                    </div>

                    <div className="flex items-start gap-3 px-4 py-3">
                      <KeyRoundIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-foreground">
                          Optional · Own Agents & APIs
                        </div>
                        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                          Sign-in is never required. Connect local agents and third-party API keys
                          anytime.
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      data-testid={`onboarding-login-${featuredMethod.id}`}
                      onClick={() => void handleStartLogin(featuredMethod.id)}
                      className="group flex h-11 w-full cursor-pointer items-center justify-between rounded-lg bg-primary px-4 text-primary-foreground transition-opacity hover:opacity-92 disabled:pointer-events-none disabled:opacity-60"
                    >
                      <span className="flex items-center gap-2.5">
                        {busyAction === `login-${featuredMethod.id}` ? (
                          <Loader2Icon className="size-4 animate-spin" />
                        ) : (
                          renderMethodIcon(featuredMethod.id, true)
                        )}
                        <span className="text-[13px] font-medium tracking-tight">
                          {featuredMethod.labelEn}
                        </span>
                        <span className="rounded-md bg-primary-foreground/18 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-primary-foreground">
                          Recommended · +500 pts
                        </span>
                      </span>
                      <ArrowRightIcon className="size-4 shrink-0 opacity-90 transition-transform group-hover:translate-x-0.5" />
                    </button>

                    <div className="relative flex items-center py-0.5">
                      <div className="h-px flex-1 bg-border/75" />
                      <span className="px-3 text-xs text-muted-foreground">Or continue with</span>
                      <div className="h-px flex-1 bg-border/75" />
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      {otherMethods.map((method) => (
                        <button
                          key={method.id}
                          type="button"
                          disabled={busyAction !== null}
                          data-testid={`onboarding-login-${method.id}`}
                          onClick={() => void handleStartLogin(method.id)}
                          className="flex h-10 cursor-pointer items-center justify-center gap-2 rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted/60 disabled:pointer-events-none disabled:opacity-60"
                        >
                          {busyAction === `login-${method.id}` ? (
                            <Loader2Icon className="size-3.5 animate-spin text-muted-foreground" />
                          ) : (
                            renderMethodIcon(method.id, false)
                          )}
                          <span>{method.id === "wechat" ? "WeChat QR" : "Phone SMS"}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* Non-blocking dignified skip button */}
              <div className="flex flex-col items-center gap-1.5 border-t border-border/70 pt-3">
                <button
                  type="button"
                  data-testid="onboarding-skip-local-byok"
                  onClick={() => void handleSkipForNow()}
                  className="cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                >
                  {t(
                    "Skip for now, use my own agents & third-party APIs",
                    "暂不登录，直接使用自有智能体与第三方 API",
                  )}
                </button>
                <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground/85">
                  <ShieldCheckIcon className="size-3.5 shrink-0 text-emerald-500" />
                  <span>
                    {t(
                      "Sign-in is optional · Credentials stay encrypted on your device.",
                      "登录并非强制 · 官方加密安全登录，账号与登录凭证仅加密保存在您的本机。",
                    )}
                  </span>
                </div>
              </div>
            </>
          ) : null}

          {step === "authorizing" ? (
            <div className="space-y-4">
              <div className="flex items-start gap-3 rounded-xl border border-primary/25 bg-primary/5 p-4">
                <Loader2Icon className="mt-0.5 size-5 shrink-0 animate-spin text-primary" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-foreground">
                    {t(
                      "Waiting for browser sign-in to complete...",
                      `正在等待浏览器完成${
                        authorizingMethod === "wechat"
                          ? "微信扫码"
                          : authorizingMethod === "phone"
                            ? "手机号验证"
                            : authorizingMethod === "google"
                              ? " Google "
                              : ""
                      }登录...`,
                    )}
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    {t(
                      "Finish signing in on the opened page. Your 500 trial credits and workspace will sync automatically.",
                      "请在打开的网页完成登录，完成后 500 体验积分与官方默认引擎将自动为您同步就绪。",
                    )}
                  </p>
                  {pendingAuthorizeUrl ? (
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-testid="onboarding-reopen-browser"
                        onClick={() => void handleReopenAuthorizeUrl()}
                      >
                        <ExternalLinkIcon className="size-3" />
                        <span>{t("Open in browser", "重新打开浏览器")}</span>
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        data-testid="onboarding-copy-authorize-url"
                        onClick={() => void handleCopyAuthorizeUrl()}
                      >
                        {copiedAuthorizeUrl ? (
                          <CheckIcon className="size-3 text-emerald-500" />
                        ) : (
                          <CopyIcon className="size-3" />
                        )}
                        <span>
                          {copiedAuthorizeUrl
                            ? t("Link copied", "已复制链接")
                            : t("Copy login link", "复制登录链接")}
                        </span>
                      </Button>
                    </div>
                  ) : null}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-medium text-muted-foreground">
                  {t(
                    "If the browser did not return automatically, paste the login callback link here:",
                    "若浏览器未自动跳回客户端，可复制页面上的登录回调链接粘贴到此处：",
                  )}
                </label>
                <div className="flex gap-2">
                  <Input
                    size="sm"
                    font="mono"
                    value={manualCallbackUrl}
                    onChange={(e) => setManualCallbackUrl(e.target.value)}
                    placeholder="botvis://auth/callback?code=...&state=..."
                  />
                  <Button
                    type="button"
                    size="sm"
                    disabled={!manualCallbackUrl.trim() || busyAction !== null}
                    onClick={() => void handleManualCallbackComplete()}
                  >
                    {t("Complete", "完成登录")}
                  </Button>
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-border/70 pt-3">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setPendingOAuthState(null);
                    setPendingAuthorizeUrl(null);
                    setCopiedAuthorizeUrl(false);
                    setAuthorizingMethod(null);
                    setErrorText(null);
                  }}
                >
                  {t("Back to login methods", "返回切换登录方式")}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => void handleSkipForNow()}
                >
                  {t("Skip for now", "暂不登录")}
                </Button>
              </div>
            </div>
          ) : null}

          {step === "success_setup" ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/35 px-4 py-3 text-xs">
                <span className="inline-flex items-center gap-2 text-muted-foreground">
                  <CoinsIcon className="size-4 shrink-0" />
                  {t("Available credits", "可用积分")}
                </span>
                {currentBalance !== null ? (
                  <span
                    className={`text-sm font-semibold tabular-nums ${currentBalance <= 0 ? "text-destructive" : "text-foreground"}`}
                  >
                    {currentBalance.toLocaleString()}
                  </span>
                ) : refreshing ? (
                  <span role="status">{t("Syncing…", "同步中…")}</span>
                ) : (
                  <Button size="xs" variant="outline" onClick={() => void refresh()}>
                    {t("Refresh credits", "刷新积分")}
                  </Button>
                )}
              </div>

              {/* Automatic Official Engines (Codex + Claude Code) Detection & Isolated Assembly */}
              <div className="space-y-3 rounded-xl border border-border bg-card p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <TerminalIcon className="size-4 text-primary" />
                    <span className="text-xs font-semibold text-foreground">
                      {t(
                        "Official AI Engines Auto-Setup (Codex & Claude Code)",
                        "官方智能引擎自动安装配置（Codex & Claude Code）",
                      )}
                    </span>
                  </div>
                  {codexStatus?.officialInstanceConfigured &&
                  claudeStatus?.officialInstanceConfigured ? (
                    <Badge variant="success" size="sm">
                      {t("All Ready", "全部就绪 · 可直接对话")}
                    </Badge>
                  ) : isInstalling || isClaudeInstalling ? (
                    <Badge variant="secondary" size="sm">
                      <DownloadCloudIcon className="mr-1 size-3" />
                      {t("Installing...", "高速下载安装中")}
                    </Badge>
                  ) : codexStatus?.installPhase === "failed" ||
                    claudeStatus?.installPhase === "failed" ? (
                    <Badge variant="destructive" size="sm">
                      {t("Attention Needed", "部分安装失败")}
                    </Badge>
                  ) : (
                    <Badge variant="outline" size="sm">
                      {t("Checking...", "正在检测环境...")}
                    </Badge>
                  )}
                </div>

                {/* 1. Codex CLI */}
                <div
                  data-testid="onboarding-codex-setup"
                  className="space-y-2 rounded-lg border border-border/70 bg-background/70 p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground">
                      Codex{" "}
                      {codexStatus?.codexCliVersion ? (
                        <span className="font-mono text-[10.5px] font-normal text-muted-foreground">
                          v{codexStatus.codexCliVersion}
                        </span>
                      ) : null}
                    </span>
                    {codexStatus?.officialInstanceConfigured ? (
                      <Badge variant="success" size="sm">
                        {t("Ready · Default", "已就绪 · 默认")}
                      </Badge>
                    ) : isInstalling ? (
                      <Badge variant="secondary" size="sm">
                        <DownloadCloudIcon className="mr-1 size-3" />
                        {t("Installing...", "安装中")}
                      </Badge>
                    ) : codexStatus?.installPhase === "failed" ? (
                      <Badge variant="destructive" size="sm">
                        {t("Failed", "失败")}
                      </Badge>
                    ) : (
                      <Badge variant="outline" size="sm">
                        {t("Checking...", "检测中")}
                      </Badge>
                    )}
                  </div>

                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {codexSetupMessage ??
                      t(
                        "Preparing Codex CLI and isolated Botvis official gateway automatically.",
                        "正在自动准备 Codex CLI 与官方隔离通道，不影响原有配置。",
                      )}
                  </p>

                  {isInstalling && codexStatus ? (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                        <span>
                          {codexStatus.installPhase === "extracting"
                            ? t("Installing Codex...", "正在解压安装 Codex...")
                            : codexStatus.installPhase === "verifying"
                              ? t("Verifying Codex...", "正在验证 Codex...")
                              : t("Downloading Codex...", "正在高速下载 Codex...")}
                        </span>
                        <span className="font-mono tabular-nums">
                          {formatByteProgress(
                            codexStatus.installDownloadedBytes,
                            codexStatus.installTotalBytes,
                          )}
                          {installPercent !== null ? ` (${installPercent}%)` : ""}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary transition-[width] duration-300"
                          style={{ width: `${installPercent ?? 18}%` }}
                        />
                      </div>
                    </div>
                  ) : null}

                  {codexStatus?.installPhase === "failed" ? (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive-foreground">
                      <span>
                        {codexStatus.installMessage ??
                          t("Codex download failed.", "Codex 下载失败，请点击重试。")}
                      </span>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={codexBusy}
                        onClick={() => void runCodexAutoSetup({ autoInstall: true })}
                      >
                        <RefreshCwIcon className="size-3" />
                        {t("Retry", "重试")}
                      </Button>
                    </div>
                  ) : null}
                </div>

                {/* 2. Claude Code CLI */}
                <div
                  data-testid="onboarding-claude-setup"
                  className="space-y-2 rounded-lg border border-border/70 bg-background/70 p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground">
                      Claude Code{" "}
                      {claudeStatus?.claudeCliVersion ? (
                        <span className="font-mono text-[10.5px] font-normal text-muted-foreground">
                          v{claudeStatus.claudeCliVersion}
                        </span>
                      ) : null}
                    </span>
                    {claudeStatus?.officialInstanceConfigured ? (
                      <Badge variant="success" size="sm">
                        {t("Ready", "已就绪")}
                      </Badge>
                    ) : isClaudeInstalling ? (
                      <Badge variant="secondary" size="sm">
                        <DownloadCloudIcon className="mr-1 size-3" />
                        {t("Installing...", "安装中")}
                      </Badge>
                    ) : claudeStatus?.installPhase === "failed" ? (
                      <Badge variant="destructive" size="sm">
                        {t("Failed", "失败")}
                      </Badge>
                    ) : (
                      <Badge variant="outline" size="sm">
                        {t("Checking...", "检测中")}
                      </Badge>
                    )}
                  </div>

                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {claudeSetupMessage ??
                      t(
                        "Preparing Claude Code CLI and isolated ~/.claude-botvis official gateway automatically.",
                        "正在自动准备 Claude Code CLI 与官方隔离通道，不影响本机原有 ~/.claude 配置。",
                      )}
                  </p>

                  {isClaudeInstalling && claudeStatus ? (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                        <span>
                          {claudeStatus.installPhase === "extracting"
                            ? t("Installing Claude Code...", "正在安装 Claude Code...")
                            : claudeStatus.installPhase === "verifying"
                              ? t("Verifying Claude Code...", "正在校验 Claude Code...")
                              : t("Downloading Claude Code...", "正在高速下载 Claude Code...")}
                        </span>
                        <span className="font-mono tabular-nums">
                          {formatByteProgress(
                            claudeStatus.installDownloadedBytes,
                            claudeStatus.installTotalBytes,
                          )}
                          {claudeInstallPercent !== null ? ` (${claudeInstallPercent}%)` : ""}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary transition-[width] duration-300"
                          style={{ width: `${claudeInstallPercent ?? 18}%` }}
                        />
                      </div>
                    </div>
                  ) : null}

                  {claudeStatus?.installPhase === "failed" ? (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive-foreground">
                      <span>
                        {claudeStatus.installMessage ??
                          t("Claude Code download failed.", "Claude Code 下载失败，请点击重试。")}
                      </span>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={claudeBusy}
                        onClick={() => void runClaudeAutoSetup({ autoInstall: true })}
                      >
                        <RefreshCwIcon className="size-3" />
                        {t("Retry", "重试")}
                      </Button>
                    </div>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <SparklesIcon className="size-3 text-primary" />
                    {t("Official Default Channel", "Botvis 官方默认通道")}
                  </span>
                  <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                    <ShieldCheckIcon className="size-3" />
                    {t("Existing local settings untouched", "独立隔离 · 不影响本机原有配置")}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                {(!codexStatus?.officialInstanceConfigured && !isInstalling) ||
                (!claudeStatus?.officialInstanceConfigured && !isClaudeInstalling) ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={codexBusy || claudeBusy}
                    onClick={() => {
                      if (!codexStatus?.officialInstanceConfigured && !isInstalling) {
                        void runCodexAutoSetup({ autoInstall: true });
                      }
                      if (!claudeStatus?.officialInstanceConfigured && !isClaudeInstalling) {
                        void runClaudeAutoSetup({ autoInstall: true });
                      }
                    }}
                  >
                    <RefreshCwIcon
                      className={`size-3.5 ${codexBusy || claudeBusy ? "animate-spin" : ""}`}
                    />
                    {t("Retry Auto-Setup", "重新检测配置")}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  data-testid="onboarding-start-chatting"
                  onClick={handleStartChatting}
                >
                  <span>{t("Start Chatting Now", "立即开始对话")}</span>
                  <ArrowRightIcon className="size-3.5" />
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </DialogPopup>
    </Dialog>
  );
}
