import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import type {
  ProviderDriverKind,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { paceOf, paceRemainingPercent, remainingPercent } from "@t3tools/shared/usageLimits";
import { formatResetsIn, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useMessages } from "gt-react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { barColor, PaceIcon, usePaceMark } from "../usage/UsageLimits";
import {
  orderProviderUsageWindows,
  parseUsageWindowDisplay,
  type UsageWindowHorizon,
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

export function ProviderAccountQuotaPanel({
  driver,
  accentColor,
  usageLimits,
  now,
  showUnsupportedNotice = false,
  className,
}: {
  readonly driver: ProviderDriverKind;
  readonly accentColor?: string | undefined;
  readonly usageLimits: ServerProviderUsageLimits | undefined;
  readonly now: number;
  readonly showUnsupportedNotice?: boolean;
  readonly className?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const formatHorizon = useFormatHorizonLabel();

  if (!usageLimits) return null;

  const windows = orderProviderUsageWindows(driver, usageLimits.windows);
  if (windows.length === 0) {
    if (usageLimits.unavailable?.reason === "unsupported" && !showUnsupportedNotice) {
      return null;
    }
    const notice = limitsNotice(usageLimits, m);
    if (!notice) return null;
    return <p className={cn("text-xs text-muted-foreground", className)}>{notice}</p>;
  }

  const color = normalizeProviderAccentColor(accentColor) ?? barColor(driver);

  return (
    <div
      data-slot="provider-account-quota"
      className={cn(
        "grid gap-1.5 rounded-lg border border-border/50 bg-muted/20 px-3 py-2",
        className,
      )}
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
                <span className="min-w-0 truncate text-muted-foreground">{parsed.scopeLabel}</span>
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
              {resetsIn ? <span className="text-2xs text-muted-foreground">{resetsIn}</span> : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
