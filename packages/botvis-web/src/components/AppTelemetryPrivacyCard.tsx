import { useEffect, useState } from "react";
import type { AppTelemetryPrivacyState } from "@botvis/contracts";
import { ShieldIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Switch } from "~/components/ui/switch";
import { useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";

export function AppTelemetryPrivacyCard() {
  const api = useBotvisApi();
  const t = useBotvisText();
  const [state, setState] = useState<AppTelemetryPrivacyState | null>(null);
  const [busyListingId, setBusyListingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads app telemetry privacy state from local control plane on mount
  useEffect(() => {
    let cancelled = false;
    void api
      .getBotStorePrivacy()
      .then((next) => {
        if (cancelled) return;
        setState(next);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : t("Failed to load app telemetry settings", "加载应用统计设置失败"),
        );
      });
    return () => {
      cancelled = true;
    };
  }, [api, t]);

  const handleToggle = async (
    listingId: string,
    enabled: boolean,
    expectedConsentEpoch: number,
  ) => {
    setBusyListingId(listingId);
    setError(null);
    try {
      const next = await api.updateBotStoreListingPrivacy(listingId, {
        enabled,
        expectedConsentEpoch,
      });
      setState(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Update failed", "更新失败"));
      void api
        .getBotStorePrivacy()
        .then(setState)
        .catch(() => {});
    } finally {
      setBusyListingId(null);
    }
  };

  if (!state) return null;

  return (
    <section
      className="space-y-3 rounded-xl border border-border bg-card p-4"
      data-testid="app-telemetry-privacy-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldIcon className="size-4 text-primary" />
          <h3 className="text-sm font-semibold text-foreground">
            {t("AI App Usage Statistics & Diagnostics", "AI 应用使用统计与诊断隐私")}
          </h3>
        </div>
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <Badge variant="outline" size="sm">
            {state.environmentLabel}
          </Badge>
          <span>
            {t(`Pending: ${state.totalPendingEvents}`, `待发送: ${state.totalPendingEvents}`)}
          </span>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        {t(
          "Allow Botvis to collect bounded install and run outcomes for opted-in store apps. Developers only see aggregate counts. Conversations, files, and logs are never sent automatically.",
          "允许 Botvis 统计已授权商店应用的安装和任务运行结果。开发者仅能查看汇总数据。不会自动发送对话、文件或日志。可随时关闭。",
        )}
      </p>

      {state.orgPolicyDisabled || !state.globalTelemetryEnabled ? (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          {state.disabledReason ??
            t("Global usage statistics are currently disabled.", "当前环境已全局关闭使用统计。")}
        </div>
      ) : null}

      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      ) : null}

      {state.listings.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
          {t("No cloud store apps installed yet.", "暂未安装来自云端商店的 AI 应用。")}
        </div>
      ) : (
        <div className="divide-y divide-border rounded-lg border border-border">
          {state.listings.map((item) => (
            <div
              key={item.listingId}
              className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-xs"
            >
              <div className="min-w-0">
                <div className="font-medium text-foreground">
                  {item.appName} <span className="text-muted-foreground">v{item.version}</span>
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {t(`Pending: ${item.pendingEventCount}`, `待发送: ${item.pendingEventCount}`)}
                  {item.lastSyncedAt
                    ? ` · ${t("Last sync", "上次同步")}: ${new Date(item.lastSyncedAt).toLocaleString()}`
                    : ""}
                </div>
              </div>
              <Switch
                checked={item.enabled}
                disabled={
                  busyListingId === item.listingId ||
                  state.orgPolicyDisabled ||
                  !state.globalTelemetryEnabled
                }
                onCheckedChange={(checked) =>
                  void handleToggle(item.listingId, checked, item.consentEpoch)
                }
              />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
