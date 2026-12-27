import {
  orderProviderUsageWindows,
  parseUsageWindowDisplay,
  type ProviderQuotaAvailabilityStatus,
  type UsageWindowHorizon,
} from "@t3tools/client-runtime/provider-settings";
import type { ProviderDriverKind, ServerProviderUsageLimits } from "@t3tools/contracts";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { formatResetsIn, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react-native";
import { Linking, Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

export function ProviderQuotaAvailabilityBadge({
  status,
}: {
  readonly status: ProviderQuotaAvailabilityStatus | null;
}) {
  const gt = useGT();
  if (!status) return null;

  switch (status) {
    case "available":
      return (
        <View className="rounded-md bg-adaptive-emerald-500-a12-a16 px-1.5 py-0.5">
          <Text textRole="micro" className="font-t3-semibold text-adaptive-emerald-700-300">
            {gt("Quota available")}
          </Text>
        </View>
      );
    case "partial":
      return (
        <View className="rounded-md border border-warning-border bg-warning px-1.5 py-0.5">
          <Text textRole="micro" className="font-t3-semibold text-warning-foreground">
            {gt("Partial quota")}
          </Text>
        </View>
      );
    case "low":
      return (
        <View className="rounded-md border border-warning-border bg-warning px-1.5 py-0.5">
          <Text textRole="micro" className="font-t3-semibold text-warning-foreground">
            {gt("Low quota")}
          </Text>
        </View>
      );
    case "exhausted":
      return (
        <View className="rounded-md border border-danger-border bg-danger px-1.5 py-0.5">
          <Text textRole="micro" className="font-t3-semibold text-danger-foreground">
            {gt("Quota exhausted")}
          </Text>
        </View>
      );
    case "rate_limited":
      return (
        <View className="rounded-md border border-warning-border bg-warning px-1.5 py-0.5">
          <Text textRole="micro" className="font-t3-semibold text-warning-foreground">
            {gt("Rate-limited")}
          </Text>
        </View>
      );
    case "verification_required":
      return (
        <View className="rounded-md border border-warning-border bg-warning px-1.5 py-0.5">
          <Text textRole="micro" className="font-t3-semibold text-warning-foreground">
            {gt("Needs verification")}
          </Text>
        </View>
      );
    case "probe_failed":
      return (
        <View className="rounded-md border border-border-subtle bg-subtle px-1.5 py-0.5">
          <Text textRole="micro" className="font-t3-medium text-foreground-muted">
            {gt("Quota unavailable")}
          </Text>
        </View>
      );
  }
}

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

export function MobileProviderQuotaPanel({
  driver,
  usageLimits,
  rateLimitedUntil,
  now,
  isRefreshing = false,
  onRefresh,
  className,
}: {
  readonly driver: ProviderDriverKind;
  readonly usageLimits: ServerProviderUsageLimits | undefined;
  readonly rateLimitedUntil?: string | undefined;
  readonly now: number;
  readonly isRefreshing?: boolean | undefined;
  readonly onRefresh?: (() => void) | undefined;
  readonly className?: string | undefined;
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

  if (usageLimits?.unavailable?.verificationRequired) {
    const notice = limitsNotice(usageLimits, m) ?? gt("Verify your account to continue.");
    const actionUrl = usageLimits.unavailable.actionUrl;
    const actionLabel =
      usageLimits.unavailable.actionLabel === "Open appeal page"
        ? gt("Open appeal page")
        : usageLimits.unavailable.actionLabel === "Verify account" ||
            !usageLimits.unavailable.actionLabel
          ? gt("Verify account")
          : usageLimits.unavailable.actionLabel;
    return (
      <View
        accessibilityRole="alert"
        className={cn(
          "gap-2 rounded-xl border border-warning-border bg-warning px-3 py-2.5",
          className,
        )}
      >
        <View className="flex-row items-start gap-2">
          <SymbolView
            name="exclamationmark.triangle"
            size={15}
            tintColorClassName="accent-warning-foreground"
          />
          <View className="min-w-0 flex-1 gap-1">
            <View className="self-start rounded bg-warning-foreground/15 px-1.5 py-0.5">
              <Text textRole="micro" className="font-t3-semibold text-warning-foreground">
                {gt("Verification required")}
              </Text>
            </View>
            <Text textRole="caption" className="text-foreground">
              {notice}
            </Text>
          </View>
        </View>
        {actionUrl || onRefresh ? (
          <View className="flex-row flex-wrap items-center gap-2 pl-6">
            {actionUrl ? (
              <Pressable
                accessibilityRole="link"
                onPress={() => void Linking.openURL(actionUrl).catch(() => undefined)}
                className="flex-row items-center gap-1 rounded-lg border border-border-subtle bg-screen px-2.5 py-1.5 active:opacity-70"
              >
                <Text textRole="caption" className="font-t3-medium text-foreground">
                  {actionLabel}
                </Text>
              </Pressable>
            ) : null}
            {onRefresh ? (
              <Pressable
                accessibilityRole="button"
                disabled={isRefreshing}
                onPress={onRefresh}
                className="flex-row items-center gap-1.5 rounded-lg border border-border-subtle bg-screen px-2.5 py-1.5 active:opacity-70"
              >
                {isRefreshing ? (
                  <AppActivityIndicator size="small" colorClassName="accent-foreground-muted" />
                ) : (
                  <SymbolView
                    name="arrow.clockwise"
                    size={12}
                    tintColorClassName="accent-foreground"
                  />
                )}
                <Text textRole="caption" className="font-t3-medium text-foreground">
                  {isRefreshing ? gt("Checking verification…") : gt("I've verified, re-check")}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  }

  const windows = usageLimits ? orderProviderUsageWindows(driver, usageLimits.windows) : [];

  if (windows.length === 0) {
    if (hasActiveRateLimitCooldown) {
      return (
        <View
          className={cn(
            "flex-row flex-wrap items-center justify-between gap-2 rounded-xl border border-warning-border bg-warning px-3 py-2",
            className,
          )}
        >
          <View className="flex-row items-center gap-1.5">
            <View className="rounded bg-warning-foreground/15 px-1.5 py-0.5">
              <Text textRole="micro" className="font-t3-semibold text-warning-foreground">
                {gt("Cooldown")}
              </Text>
            </View>
            <Text textRole="caption" className="text-warning-foreground">
              {gt("Temporarily rate-limited")}
            </Text>
          </View>
          {rateLimitResetsIn ? (
            <Text textRole="micro" className="tabular-nums text-foreground-muted">
              {rateLimitResetsIn}
            </Text>
          ) : null}
        </View>
      );
    }
    if (!usageLimits || usageLimits.unavailable?.reason === "unsupported") {
      return null;
    }
    const notice = limitsNotice(usageLimits, m);
    if (!notice) return null;
    return (
      <View
        className={cn(
          "flex-row flex-wrap items-center justify-between gap-2 rounded-xl border border-border-subtle bg-subtle/40 px-3 py-2",
          className,
        )}
      >
        <Text textRole="caption" className="min-w-0 flex-1 text-foreground-muted">
          {notice}
        </Text>
        {onRefresh && usageLimits.unavailable?.reason === "probeFailed" ? (
          <Pressable
            accessibilityRole="button"
            disabled={isRefreshing}
            onPress={onRefresh}
            className="flex-row items-center gap-1 rounded-lg bg-subtle px-2 py-1 active:opacity-70"
          >
            {isRefreshing ? (
              <AppActivityIndicator size="small" colorClassName="accent-foreground-muted" />
            ) : (
              <SymbolView
                name="arrow.clockwise"
                size={11}
                tintColorClassName="accent-foreground-muted"
              />
            )}
            <Text textRole="micro" className="font-t3-medium text-foreground-muted">
              {gt("Refresh quota")}
            </Text>
          </Pressable>
        ) : null}
      </View>
    );
  }

  const showRateLimitCooldownBanner =
    hasActiveRateLimitCooldown && windows.every((window) => remainingPercent(window) > 0);

  return (
    <View
      className={cn(
        "gap-2 rounded-xl border border-border-subtle bg-subtle/35 px-3 py-2.5",
        className,
      )}
    >
      {windows.map((window) => {
        const remaining = remainingPercent(window);
        const exhausted = remaining <= 0;
        const low = !exhausted && remaining <= 20;
        const resetsIn = formatResetsIn(window, now, m);
        const parsed = parseUsageWindowDisplay(window);
        const horizonText = formatHorizon(parsed.horizon);

        return (
          <View key={window.id} className="gap-1">
            <View className="flex-row items-center justify-between gap-2">
              <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
                <View className="rounded bg-subtle px-1.5 py-0.5">
                  <Text textRole="micro" className="font-t3-medium tabular-nums text-foreground">
                    {horizonText}
                  </Text>
                </View>
                {parsed.scopeLabel ? (
                  <Text
                    textRole="caption"
                    className="min-w-0 shrink text-foreground-muted"
                    numberOfLines={1}
                  >
                    {parsed.scopeLabel}
                  </Text>
                ) : null}
              </View>
              <View className="shrink-0 flex-row items-center gap-1.5">
                <Text
                  textRole="caption"
                  className={cn(
                    "font-t3-semibold tabular-nums",
                    exhausted
                      ? "text-danger-foreground"
                      : low
                        ? "text-warning-foreground"
                        : "text-foreground",
                  )}
                >
                  {exhausted ? gt("Limit reached") : gt("{remaining}% left", { remaining })}
                </Text>
                {resetsIn ? (
                  <Text textRole="micro" className="tabular-nums text-foreground-muted">
                    {resetsIn}
                  </Text>
                ) : null}
              </View>
            </View>
            <View className="h-1.5 overflow-hidden rounded-full bg-subtle">
              {remaining > 0 ? (
                <View
                  className={cn(
                    "h-full rounded-full",
                    low ? "bg-warning-foreground" : "bg-adaptive-emerald-600-400",
                  )}
                  style={{ width: `${Math.min(100, Math.max(0, remaining))}%` }}
                />
              ) : null}
            </View>
          </View>
        );
      })}
      {showRateLimitCooldownBanner ? (
        <View className="flex-row flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-1.5">
          <View className="flex-row items-center gap-1.5">
            <View className="rounded bg-warning px-1.5 py-0.5">
              <Text textRole="micro" className="font-t3-semibold text-warning-foreground">
                {gt("Cooldown")}
              </Text>
            </View>
            <Text textRole="caption" className="text-warning-foreground">
              {gt("Temporarily rate-limited")}
            </Text>
          </View>
          {rateLimitResetsIn ? (
            <Text textRole="micro" className="tabular-nums text-foreground-muted">
              {rateLimitResetsIn}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
