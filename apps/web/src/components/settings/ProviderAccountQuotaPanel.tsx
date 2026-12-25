import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import type {
  ProviderDriverKind,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { paceOf, paceRemainingPercent, remainingPercent } from "@t3tools/shared/usageLimits";
import { formatResetsIn, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  XIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { usePrimarySettings } from "../../hooks/useSettings";
import { hasBotvisFeature } from "../../product/ProductSlots";
import { ChatGptDotRateLimitNudge } from "@botvis/web";
import { ensureLocalApi } from "../../localApi";
import { cn } from "../../lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { barColor, PaceIcon, usePaceMark } from "../usage/UsageLimits";
import {
  orderProviderUsageWindows,
  parseUsageWindowDisplay,
  type UsageWindowHorizon,
  type VerificationRecheckOutcome,
} from "./providerAccounts.logic";

function useFormatHorizonLabel() {
  const gt = useGT();
  return (horizon: UsageWindowHorizon): string => {
    switch (horizon.kind) {
      case "hours":
        return gt("{count}h", { count: horizon.value });
      case "days":
        return gt("{count}d", { count: horizon.value });
      case "weekly":
        return gt("7d");
      case "monthly":
        return gt("30d");
      case "session":
        return gt("Session");
      case "custom":
        return horizon.label;
    }
  };
}

function QuotaWindowBar({
  color,
  window,
  now,
}: {
  readonly color: string;
  readonly window: ServerProviderUsageWindow;
  readonly now: number;
}) {
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const gt = useGT();
  const m = useMessages();
  const remaining = remainingPercent(window);
  const timeLeft = paceRemainingPercent(window, now);
  const [barRef, paceMark] = usePaceMark(timeLeft);
  const resetsIn = formatResetsIn(window, now, m);
  const resetsAt = window.resetsAt
    ? formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)
    : null;
  const barFillColor = remaining <= 20 ? "var(--warning)" : color;
  const ariaLabel = resetsIn
    ? gt("{label}: {remaining}% left, {resetsIn}", {
        label: window.label,
        remaining,
        resetsIn,
      })
    : gt("{label}: {remaining}% left", { label: window.label, remaining });

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div
            ref={barRef}
            role="img"
            aria-label={ariaLabel}
            tabIndex={0}
            className="relative h-5 cursor-default rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
      >
        <div className="absolute inset-0" style={paceMark?.gap}>
          <div className="absolute inset-x-0 inset-y-1.5 rounded-full bg-muted" />
          {remaining > 0 ? (
            <div
              className="absolute inset-y-1.5 left-0 rounded-full transition-[width] duration-200"
              style={{ width: `${remaining}%`, backgroundColor: barFillColor }}
            />
          ) : null}
        </div>
        {paceMark ? (
          <span
            aria-hidden
            className="absolute inset-y-1 w-0.5 -translate-x-1/2 rounded-full bg-foreground"
            style={paceMark.tick}
          />
        ) : null}
      </TooltipTrigger>
      <TooltipPopup side="top">
        <div className="flex flex-col gap-0.5">
          <span className="font-medium text-foreground">{window.label}</span>
          <span className="text-foreground">
            {timeLeft !== null
              ? gt("{remaining}% left · {timeLeft}% of the window left", { remaining, timeLeft })
              : gt("{remaining}% left", { remaining })}
          </span>
          {timeLeft !== null ? (
            <span className="text-muted-foreground">
              <T>The line is where even spending would be.</T>
            </span>
          ) : null}
          {resetsAt ? (
            <span className="text-muted-foreground">
              {resetsIn
                ? gt("Resets {resetsAt} · {resetsIn}", { resetsAt, resetsIn })
                : gt("Resets {resetsAt}", { resetsAt })}
            </span>
          ) : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

function VerificationRequiredNoticeCard({
  message,
  actionUrl,
  actionLabel,
  accountEmail,
  isRefreshing = false,
  verificationOutcome = null,
  onRecheckVerification,
  className,
}: {
  readonly message: string;
  readonly actionUrl?: string | undefined;
  readonly actionLabel?: string | undefined;
  readonly accountEmail?: string | undefined;
  readonly isRefreshing?: boolean | undefined;
  readonly verificationOutcome?: VerificationRecheckOutcome | null | undefined;
  readonly onRecheckVerification?: (() => void) | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const [awaitingBrowserReturn, setAwaitingBrowserReturn] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "verification link",
      unavailableMessage: msg("Clipboard API is unavailable while copying verification link."),
      failureMessage: msg("Failed to copy verification link to the clipboard."),
    },
  });
  const label =
    actionLabel === "Open appeal page"
      ? gt("Open appeal page")
      : actionLabel === "Verify account" || !actionLabel
        ? gt("Verify account")
        : actionLabel;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window focus/visibility listeners to auto-recheck verification when returning from the browser
  useEffect(() => {
    if (!awaitingBrowserReturn || !onRecheckVerification) return;
    let consumed = false;
    let leftWindow = document.visibilityState === "hidden" || !document.hasFocus();
    const markLeft = () => {
      if (consumed) return;
      leftWindow = true;
    };
    const triggerRecheck = () => {
      if (consumed || !leftWindow || document.visibilityState === "hidden") return;
      consumed = true;
      leftWindow = false;
      setAwaitingBrowserReturn(false);
      onRecheckVerification();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        markLeft();
      } else {
        triggerRecheck();
      }
    };
    window.addEventListener("blur", markLeft);
    window.addEventListener("focus", triggerRecheck);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("blur", markLeft);
      window.removeEventListener("focus", triggerRecheck);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [awaitingBrowserReturn, onRecheckVerification]);

  const statusHint = isRefreshing
    ? gt("Checking verification status with Google. This may take a few seconds…")
    : awaitingBrowserReturn && onRecheckVerification
      ? gt(
          "After finishing verification in your browser, return here to check automatically or click Re-check.",
        )
      : verificationOutcome === "still_required"
        ? accountEmail
          ? gt(
              "Just checked: Google still requires verification. Make sure your browser is signed in to {email}, or try again shortly.",
              { email: accountEmail },
            )
          : gt(
              "Just checked: Google still requires verification. Make sure your browser is signed in to the same account, or try again shortly.",
            )
        : verificationOutcome === "probe_failed"
          ? gt("Could not confirm verification status. Please try again.")
          : null;

  return (
    <div
      data-slot="provider-account-verification"
      role="alert"
      className={cn(
        "flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs",
        className,
      )}
    >
      <div className="flex items-start gap-2 text-warning">
        <AlertTriangleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="shrink-0 rounded bg-warning/15 px-1.5 py-0.5 text-2xs font-medium text-warning">
            {gt("Verification required")}
          </span>
          <span className="min-w-0 text-foreground/90">{message}</span>
        </div>
      </div>
      {actionUrl || onRecheckVerification ? (
        <div className="flex flex-wrap items-center gap-1.5 ps-5.5">
          {actionUrl ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={(event) => {
                event.stopPropagation();
                if (onRecheckVerification) setAwaitingBrowserReturn(true);
                void ensureLocalApi().shell.openExternal(actionUrl);
              }}
            >
              <ExternalLinkIcon aria-hidden />
              {label}
            </Button>
          ) : null}
          {onRecheckVerification ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={isRefreshing}
              aria-busy={isRefreshing}
              onClick={(event) => {
                event.stopPropagation();
                setAwaitingBrowserReturn(false);
                onRecheckVerification();
              }}
            >
              <RefreshIcon refreshing={isRefreshing} />
              {isRefreshing ? gt("Checking verification…") : gt("I've verified, re-check")}
            </Button>
          ) : null}
          {actionUrl ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={(event) => {
                event.stopPropagation();
                if (onRecheckVerification) setAwaitingBrowserReturn(true);
                copyToClipboard(actionUrl, undefined);
              }}
            >
              {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
              {isCopied ? gt("Copied link") : gt("Copy link")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {statusHint ? (
        <p
          role="status"
          data-slot="provider-account-verification-status"
          className="ps-5.5 text-2xs leading-relaxed text-muted-foreground"
        >
          {statusHint}
        </p>
      ) : null}
    </div>
  );
}

function VerificationRestoredBanner({
  onDismiss,
  className,
}: {
  readonly onDismiss?: (() => void) | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  return (
    <div
      data-slot="provider-account-verified"
      role="status"
      className={cn(
        "flex items-center justify-between gap-2 rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-xs",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2 text-success">
        <CheckCircle2Icon aria-hidden className="size-3.5 shrink-0" />
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="shrink-0 rounded bg-success/15 px-1.5 py-0.5 text-2xs font-medium text-success">
            {gt("Verified")}
          </span>
          <span className="min-w-0 text-foreground/90">
            {gt("Account verification succeeded. Quota limits are restored.")}
          </span>
        </div>
      </div>
      {onDismiss ? (
        <Button
          type="button"
          size="icon-micro"
          variant="ghost-muted"
          aria-label={gt("Dismiss verification notice")}
          onClick={(event) => {
            event.stopPropagation();
            onDismiss();
          }}
        >
          <XIcon aria-hidden className="size-3.5" />
        </Button>
      ) : null}
    </div>
  );
}

export function ProviderAccountQuotaPanel({
  driver,
  accentColor,
  usageLimits,
  rateLimitedUntil,
  now,
  showUnsupportedNotice = false,
  accountEmail,
  instanceId,
  displayName,
  isRefreshing = false,
  verificationOutcome = null,
  onRecheckVerification,
  onDismissVerifiedNotice,
  className,
}: {
  readonly driver: ProviderDriverKind;
  readonly accentColor?: string | undefined;
  readonly usageLimits: ServerProviderUsageLimits | undefined;
  readonly rateLimitedUntil?: string | undefined;
  readonly now: number;
  readonly showUnsupportedNotice?: boolean;
  readonly accountEmail?: string | undefined;
  readonly instanceId?: string | undefined;
  readonly displayName?: string | undefined;
  readonly isRefreshing?: boolean | undefined;
  readonly verificationOutcome?: VerificationRecheckOutcome | null | undefined;
  readonly onRecheckVerification?: (() => void) | undefined;
  readonly onDismissVerifiedNotice?: (() => void) | undefined;
  readonly className?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const formatHorizon = useFormatHorizonLabel();

  const rateLimitUntilMs =
    rateLimitedUntil !== undefined ? Date.parse(rateLimitedUntil) : Number.NaN;
  const hasActiveRateLimitCooldown = Number.isFinite(rateLimitUntilMs) && rateLimitUntilMs > now;
  const rateLimitResetsIn = hasActiveRateLimitCooldown
    ? formatResetsIn(
        {
          id: "rate_limit",
          kind: "session",
          label: "",
          usedPercent: 100,
          resetsAt: rateLimitedUntil,
        },
        now,
        m,
      )
    : null;

  if (!usageLimits && !hasActiveRateLimitCooldown) return null;

  const windows = usageLimits ? orderProviderUsageWindows(driver, usageLimits.windows) : [];
  if (usageLimits?.unavailable?.verificationRequired) {
    const notice = limitsNotice(usageLimits, m) ?? gt("Verify your account to continue.");
    return (
      <VerificationRequiredNoticeCard
        message={notice}
        actionUrl={usageLimits.unavailable.actionUrl}
        actionLabel={usageLimits.unavailable.actionLabel}
        accountEmail={accountEmail}
        isRefreshing={isRefreshing}
        verificationOutcome={verificationOutcome}
        onRecheckVerification={onRecheckVerification}
        className={className}
      />
    );
  }
  const showVerifiedBanner =
    verificationOutcome === "verified" && usageLimits?.unavailable === undefined;
  if (windows.length === 0) {
    if (hasActiveRateLimitCooldown) {
      return (
        <div className={cn("flex flex-col gap-2", className)}>
          {showVerifiedBanner ? (
            <VerificationRestoredBanner onDismiss={onDismissVerifiedNotice} />
          ) : null}
          <div
            data-slot="provider-account-quota"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2 text-xs"
          >
            <span className="inline-flex items-center gap-1.5 text-warning">
              <span className="shrink-0 rounded bg-warning/15 px-1.5 py-0.5 text-2xs font-medium text-warning">
                {gt("Cooldown")}
              </span>
              <span>{gt("Temporarily rate-limited")}</span>
            </span>
            {rateLimitResetsIn ? (
              <span className="text-2xs tabular-nums text-muted-foreground">
                {rateLimitResetsIn}
              </span>
            ) : null}
          </div>
        </div>
      );
    }
    if (!usageLimits) return null;
    if (showVerifiedBanner) {
      return (
        <VerificationRestoredBanner onDismiss={onDismissVerifiedNotice} className={className} />
      );
    }
    if (usageLimits.unavailable?.reason === "unsupported" && !showUnsupportedNotice) {
      return null;
    }
    const notice = limitsNotice(usageLimits, m);
    if (!notice) return null;
    return <p className={cn("text-xs text-muted-foreground", className)}>{notice}</p>;
  }

  const showRateLimitCooldownBanner =
    hasActiveRateLimitCooldown && windows.every((window) => remainingPercent(window) > 0);
  const color = normalizeProviderAccentColor(accentColor) ?? barColor(driver);

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {showVerifiedBanner ? (
        <VerificationRestoredBanner onDismiss={onDismissVerifiedNotice} />
      ) : null}
      <div
        data-slot="provider-account-quota"
        className="grid gap-1.5 rounded-lg border border-border/50 bg-muted/20 px-3 py-2"
      >
        {windows.map((window) => {
          const remaining = remainingPercent(window);
          const exhausted = remaining <= 0;
          const low = !exhausted && remaining <= 20;
          const pace = paceOf(window, now);
          const resetsIn = formatResetsIn(window, now, m);
          const parsed = parseUsageWindowDisplay(window);
          const horizonText = formatHorizon(parsed.horizon);

          return (
            <div
              key={window.id}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 @min-[36rem]/providers:grid-cols-[minmax(7rem,13rem)_minmax(5rem,1fr)_minmax(10rem,auto)]"
            >
              <div className="flex min-w-0 items-center gap-1.5 text-xs">
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-2xs font-medium text-foreground/85 tabular-nums">
                  {horizonText}
                </span>
                {parsed.scopeLabel ? (
                  <span className="min-w-0 truncate text-muted-foreground">
                    {parsed.scopeLabel}
                  </span>
                ) : null}
              </div>

              <div className="col-span-2 order-3 @min-[36rem]/providers:col-span-1 @min-[36rem]/providers:order-none">
                <QuotaWindowBar color={color} window={window} now={now} />
              </div>

              <div className="flex shrink-0 items-center justify-end gap-2 text-xs whitespace-nowrap tabular-nums">
                <span
                  className={cn(
                    "font-medium",
                    exhausted ? "text-destructive" : low ? "text-warning" : "text-foreground",
                  )}
                >
                  {exhausted ? gt("Limit reached") : gt("{remaining}% left", { remaining })}
                </span>
                {pace ? <PaceIcon pace={pace} /> : null}
                {resetsIn ? (
                  <span className="text-2xs text-muted-foreground">{resetsIn}</span>
                ) : null}
              </div>
            </div>
          );
        })}
        {showRateLimitCooldownBanner ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-1.5 text-xs">
            <span className="inline-flex items-center gap-1.5 text-warning">
              <span className="shrink-0 rounded bg-warning/15 px-1.5 py-0.5 text-2xs font-medium text-warning">
                {gt("Cooldown")}
              </span>
              <span>{gt("Temporarily rate-limited")}</span>
            </span>
            {rateLimitResetsIn ? (
              <span className="text-2xs tabular-nums text-muted-foreground">
                {rateLimitResetsIn}
              </span>
            ) : null}
          </div>
        ) : null}
        {hasBotvisFeature &&
        driver === "codex" &&
        (hasActiveRateLimitCooldown || windows.some((window) => remainingPercent(window) <= 0)) ? (
          <ChatGptDotRateLimitNudge
            instanceId={instanceId}
            displayName={displayName}
            accountEmail={accountEmail}
          />
        ) : null}
      </div>
    </div>
  );
}
