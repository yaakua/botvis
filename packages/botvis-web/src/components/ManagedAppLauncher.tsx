import { useState } from "react";
import {
  AlertTriangleIcon,
  ExternalLinkIcon,
  LayoutGridIcon,
  PlayIcon,
  RotateCcwIcon,
} from "lucide-react";
import type { ManagedSystem } from "@botvis/contracts";
import { managedAppFailure } from "@t3tools/client-runtime/configuration-repair";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { useBotvisApi, useBotvisBaseUrl } from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { openManagedApp } from "./managedAppLaunch.ts";
import { ConfigurationRepairButton } from "./McpRepairButton.tsx";

export function useManagedAppStart(system: ManagedSystem, onChanged?: (() => void) | undefined) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const [starting, setStarting] = useState(false);
  const [attempt, setAttempt] = useState<{ before: ManagedSystem; result: ManagedSystem } | null>(
    null,
  );
  const unchanged =
    attempt &&
    attempt.before.id === system.id &&
    attempt.before.updatedAt === system.updatedAt &&
    attempt.before.status === system.status;
  const current = unchanged ? attempt.result : system;
  const busy = starting || current.status === "starting";
  const failure = busy ? null : managedAppFailure(current, t);

  const start = async () => {
    if (busy) return;
    setStarting(true);
    setAttempt(null);
    try {
      const result = await api.startManagedSystem(system.id);
      setAttempt({ before: system, result });
      onChanged?.();
      return result;
    } catch (error) {
      setAttempt({
        before: system,
        result: { ...system, status: "error", lastError: String(error) },
      });
    } finally {
      setStarting(false);
    }
  };
  return { system: current, start, busy, failure, clearAttempt: () => setAttempt(null) };
}

export function ManagedAppFailure({
  failure,
  onRetry,
}: {
  readonly failure: NonNullable<ReturnType<typeof managedAppFailure>>;
  readonly onRetry?: () => void;
}) {
  const t = useBotvisText();
  return (
    <div className="flex min-w-0 flex-col items-start gap-3 text-left text-xs">
      <div role="alert" className="flex items-start gap-2">
        <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">
            {t("App failed to start", "应用启动失败")}
          </p>
          <p className="leading-relaxed text-balance text-muted-foreground">{failure.reason}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 pl-6">
        {onRetry ? (
          <Button type="button" size="sm" onClick={onRetry}>
            <RotateCcwIcon className="size-3.5" />
            {t("Retry start", "重新启动")}
          </Button>
        ) : null}
        <ConfigurationRepairButton request={failure.repair} />
      </div>
    </div>
  );
}

export function ManagedAppLauncher({
  system: snapshot,
  onChanged,
  onOpenPanel,
}: {
  readonly system: ManagedSystem;
  readonly onChanged: () => void;
  readonly onOpenPanel: () => void;
}) {
  const t = useBotvisText();
  const base = useBotvisBaseUrl();
  const { system, start, busy, failure } = useManagedAppStart(snapshot, onChanged);
  const running = system.status === "running";
  const [openError, setOpenError] = useState<string | null>(null);
  return (
    <div className="space-y-3 rounded-xl border border-border bg-card p-4 text-left shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-48 space-y-1">
          <div className="flex items-center gap-2">
            <LayoutGridIcon className="size-4 shrink-0 text-primary" />
            <span className="truncate text-sm font-medium text-foreground">{system.name}</span>
            {!failure ? (
              <Badge variant={running ? "secondary" : "outline"} size="sm">
                {busy
                  ? t("Starting", "启动中")
                  : running
                    ? t("Running", "运行中")
                    : t("Stopped", "未启动")}
              </Badge>
            ) : null}
          </div>
          {system.description ? (
            <p className="line-clamp-2 text-xs text-balance text-muted-foreground">
              {system.description}
            </p>
          ) : null}
        </div>
        {!failure ? (
          <div className="flex flex-wrap items-center gap-2">
            {!running ? (
              <Button type="button" size="sm" disabled={busy} onClick={() => void start()}>
                <PlayIcon className="size-3.5" />
                {busy ? t("Starting...", "启动中...") : t("Launch App", "启动应用")}
              </Button>
            ) : system.proxyBasePath ? (
              <>
                <Button type="button" size="sm" variant="outline" onClick={onOpenPanel}>
                  <LayoutGridIcon className="size-3.5" />
                  {t("Side Panel", "应用内打开")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setOpenError(null);
                    void openManagedApp(base, system.proxyBasePath).catch((error: unknown) =>
                      setOpenError(String(error)),
                    );
                  }}
                >
                  <ExternalLinkIcon className="size-3.5" />
                  {t("Open App", "打开应用")}
                </Button>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
      {failure ? (
        <div className="border-t border-border/70 pt-3">
          <ManagedAppFailure failure={failure} onRetry={() => void start()} />
        </div>
      ) : running && openError ? (
        <p role="alert" className="break-all text-xs text-destructive">
          {openError}
        </p>
      ) : null}
    </div>
  );
}
