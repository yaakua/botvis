import { useCallback, useState } from "react";
import {
  AlertTriangleIcon,
  BarChart3Icon,
  KeyRoundIcon,
  PauseIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ShieldOffIcon,
  UsersIcon,
} from "lucide-react";
import {
  DISTRIBUTION_VIDEO_PLATFORMS,
  type AssetHubProject,
  type DistributionAnalyticsGrant,
  type DistributionDashboardSummary,
  type DistributionMetricSnapshot,
  type DistributionOperationsDigest,
  type DistributionPlatform,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { useBotvisApi, useBotvisRefreshEffect } from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";

const PLATFORM_LABELS: Record<string, string> = {
  douyin: "抖音",
  xiaohongshu: "小红书",
  wechat_channels: "视频号",
  bilibili: "B站",
  youtube: "YouTube",
};

function targetStatusVariant(status: string): "default" | "secondary" | "outline" | "destructive" {
  if (status === "published" || status === "scheduled") return "default";
  if (
    status === "unknown_result" ||
    status === "failed" ||
    status === "rejected" ||
    status.startsWith("paused_account") ||
    status === "expired_missed_schedule"
  ) {
    return "destructive";
  }
  if (status.startsWith("paused_") || status === "awaiting_manual_submit") return "secondary";
  return "outline";
}

function fmtMetric(val: number | null): string {
  return val === null || val === undefined ? "-" : val.toLocaleString();
}

export function DistributionDashboardPanel({
  projects,
  selectedProjectId,
}: {
  readonly projects: ReadonlyArray<AssetHubProject>;
  readonly selectedProjectId: string;
}) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const projectId = selectedProjectId || projects[0]?.id || "";

  const [section, setSection] = useState<"plans" | "accounts" | "analytics">("plans");
  const [summary, setSummary] = useState<DistributionDashboardSummary | null>(null);
  const [grants, setGrants] = useState<DistributionAnalyticsGrant[]>([]);
  const [snapshots, setSnapshots] = useState<DistributionMetricSnapshot[]>([]);
  const [digest, setDigest] = useState<DistributionOperationsDigest | null>(null);
  const [windowType, setWindowType] = useState<"cumulative" | "daily_delta">("cumulative");
  const [pairingCode, setPairingCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [youtubeStatus, setYoutubeStatus] = useState<{
    auto_submit_flag: boolean;
    oauth_configured: boolean;
    reason: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setError(null);
    try {
      const [planRes, ytRes, analyticsRes] = await Promise.all([
        api.getDistSummary(projectId),
        api.getDistYoutubeStatus(),
        api.getDistAnalytics({ projectId, windowType, periodDays: 7 }),
      ]);
      setSummary(planRes.summary);
      setYoutubeStatus(ytRes.youtube);
      setGrants(analyticsRes.grants);
      setSnapshots(analyticsRes.snapshots);
      setDigest(analyticsRes.digest);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [api, projectId, windowType]);

  useBotvisRefreshEffect(loadData);

  const handleToggleFlag = async (
    platform: DistributionPlatform,
    field: "fill" | "autoSubmit" | "analytics",
    nextVal: boolean,
  ) => {
    try {
      await api.updateDistFlags({ [platform]: { [field]: nextVal } });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePairingCode = async () => {
    try {
      const res = await api.createDistPairingCode();
      setPairingCode({ code: res.pairing_code, expiresAt: res.expires_at });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTargetAction = async (body: Record<string, unknown>) => {
    try {
      await api.controlDistTarget(body);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRevokeGrant = async (grantId: string) => {
    try {
      await api.mutateDistAnalytics({ action: "revoke", grant_id: grantId });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  if (!projectId) {
    return (
      <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
        {t(
          "Create or select a project first to view multi-platform distribution.",
          "请先创建或选择一个项目以查看多平台分发与复盘。",
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant={section === "plans" ? "secondary" : "ghost"}
            onClick={() => setSection("plans")}
          >
            {t("Plans & Queue", "分发计划与队列")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={section === "accounts" ? "secondary" : "ghost"}
            onClick={() => setSection("accounts")}
          >
            <UsersIcon className="size-3.5" />
            <span>{t("Accounts & Schedules", "账号与定时")}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant={section === "analytics" ? "secondary" : "ghost"}
            onClick={() => setSection("analytics")}
          >
            <BarChart3Icon className="size-3.5" />
            <span>{t("Operations Analytics", "运营复盘")}</span>
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => void handlePairingCode()}
          >
            <KeyRoundIcon className="size-3.5" />
            <span>{t("Generate Pairing Code", "生成插件配对码")}</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={loading}
            onClick={() => void loadData()}
          >
            <RefreshCwIcon className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>{t("Refresh", "刷新")}</span>
          </Button>
        </div>
      </div>

      {pairingCode ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/40 bg-primary/5 px-3 py-2 text-xs">
          <span>
            {t("One-time extension pairing code:", "一次性插件配对码：")}{" "}
            <code className="rounded bg-background px-1.5 py-0.5 font-mono font-semibold">
              {pairingCode.code}
            </code>
          </span>
          <span className="text-muted-foreground">
            {t("Expires:", "有效期至：")} {new Date(pairingCode.expiresAt).toLocaleTimeString()}
          </span>
        </div>
      ) : null}

      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      ) : null}

      {summary ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-md border border-border bg-card p-3">
            <div className="text-[11px] text-muted-foreground">{t("Total Plans", "分发计划")}</div>
            <div className="mt-1 font-mono text-lg font-semibold">
              {summary.plans_summary.total}
            </div>
          </div>
          <div className="rounded-md border border-border bg-card p-3">
            <div className="text-[11px] text-muted-foreground">
              {t("Paired Executors", "已配对插件")}
            </div>
            <div className="mt-1 font-mono text-lg font-semibold">
              {summary.executors.filter((e) => e.status === "active").length}
            </div>
          </div>
          <div className="rounded-md border border-border bg-card p-3">
            <div className="text-[11px] text-muted-foreground">
              {t("Unknown Results", "待核验结果")}
            </div>
            <div className="mt-1 font-mono text-lg font-semibold text-amber-600 dark:text-amber-400">
              {summary.plans_summary.unknown_targets}
            </div>
          </div>
          <div className="rounded-md border border-border bg-card p-3">
            <div className="text-[11px] text-muted-foreground">
              {t("Missed Schedules", "已过期定时")}
            </div>
            <div className="mt-1 font-mono text-lg font-semibold text-destructive">
              {summary.plans_summary.missed_schedule_targets}
            </div>
          </div>
        </div>
      ) : null}

      {section === "plans" && summary ? (
        <div className="space-y-4">
          <div className="rounded-md border border-border bg-card p-3">
            <div className="mb-2 text-xs font-medium">
              {t("Platform Feature Switches", "分平台能力开关")}
            </div>
            <div className="grid gap-2 sm:grid-cols-5">
              {DISTRIBUTION_VIDEO_PLATFORMS.map((plat) => {
                const f = summary.flags[plat];
                return (
                  <div key={plat} className="space-y-1.5 rounded border border-border p-2 text-xs">
                    <div className="font-medium">{PLATFORM_LABELS[plat] ?? plat}</div>
                    <label className="flex items-center justify-between text-[11px]">
                      <span>{t("Fill", "填充")}</span>
                      <input
                        type="checkbox"
                        checked={f.fill}
                        onChange={(e) => void handleToggleFlag(plat, "fill", e.target.checked)}
                      />
                    </label>
                    <label className="flex items-center justify-between text-[11px]">
                      <span>{t("Auto", "自动提交")}</span>
                      <input
                        type="checkbox"
                        checked={f.autoSubmit}
                        disabled={plat !== "youtube"}
                        onChange={(e) =>
                          void handleToggleFlag(plat, "autoSubmit", e.target.checked)
                        }
                      />
                    </label>
                    <label className="flex items-center justify-between text-[11px]">
                      <span>{t("Stats", "数据采集")}</span>
                      <input
                        type="checkbox"
                        checked={f.analytics}
                        onChange={(e) => void handleToggleFlag(plat, "analytics", e.target.checked)}
                      />
                    </label>
                  </div>
                );
              })}
            </div>
            {youtubeStatus ? (
              <div className="mt-2 text-[11px] text-muted-foreground">{youtubeStatus.reason}</div>
            ) : null}
          </div>

          <div className="space-y-2">
            {summary.recent_plans.length === 0 ? (
              <div className="rounded-md border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                {t(
                  "No distribution plans yet. Start from ClipCraft with 'Prepare Distribution'.",
                  "暂无分发计划，可在影匠中点击「准备分发」发起。",
                )}
              </div>
            ) : (
              summary.recent_plans.map((plan) => (
                <div key={plan.id} className="rounded-md border border-border bg-card p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium">{plan.title}</span>
                      <Badge variant="outline" className="text-[10px]">
                        {plan.status}
                      </Badge>
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        void handleTargetAction({ action: "pause_plan", plan_id: plan.id })
                      }
                    >
                      <PauseIcon className="size-3" />
                      <span>{t("Pause", "暂停")}</span>
                    </Button>
                  </div>
                  <div className="mt-2 divide-y divide-border">
                    {plan.targets.map((tgt) => (
                      <div
                        key={tgt.id}
                        className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium">
                              {PLATFORM_LABELS[tgt.platform] ?? tgt.platform}
                            </span>
                            <Badge
                              variant={targetStatusVariant(tgt.status)}
                              className="text-[10px]"
                            >
                              {tgt.status}
                            </Badge>
                            {tgt.account_handle ? (
                              <span className="text-[11px] text-muted-foreground">
                                {tgt.account_handle}
                              </span>
                            ) : null}
                            {tgt.scheduled_at_utc ? (
                              <span className="text-[11px] text-muted-foreground">
                                {tgt.scheduled_at_utc} ({tgt.timezone})
                              </span>
                            ) : null}
                          </div>
                          {tgt.error_message ? (
                            <div className="flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400">
                              <AlertTriangleIcon className="size-3" />
                              <span>{tgt.error_message}</span>
                            </div>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-1">
                          {tgt.status === "paused_user" || tgt.status === "failed" ? (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={() =>
                                void handleTargetAction({
                                  action: "retry_target",
                                  target_id: tgt.id,
                                })
                              }
                            >
                              <RotateCcwIcon className="size-3" />
                              <span>{t("Retry", "仅重试")}</span>
                            </Button>
                          ) : null}
                          {tgt.unknown_result_flag ? (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={() =>
                                void handleTargetAction({
                                  action: "reconcile_unknown",
                                  target_id: tgt.id,
                                  outcome: "confirmed_not_uploaded",
                                })
                              }
                            >
                              <span>{t("Mark Not Uploaded", "确认未上传")}</span>
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      {section === "accounts" && summary ? (
        <div className="rounded-md border border-border bg-card p-3 text-xs">
          <div className="mb-2 font-medium">{t("Bound Platform Accounts", "已绑定平台账号")}</div>
          {summary.accounts.length === 0 ? (
            <div className="text-muted-foreground">
              {t("No bound accounts yet.", "暂未绑定平台账号。")}
            </div>
          ) : (
            <div className="divide-y divide-border">
              {summary.accounts.map((acc) => (
                <div key={acc.id} className="flex items-center justify-between py-2">
                  <div>
                    <span className="font-medium">
                      {PLATFORM_LABELS[acc.platform] ?? acc.platform}
                    </span>
                    <span className="ml-2 text-muted-foreground">
                      {acc.account_display_name || acc.account_handle || acc.account_id}
                    </span>
                  </div>
                  <Badge variant="outline" className="text-[10px]">
                    {acc.browser_profile || t("default", "默认配置")}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {section === "analytics" ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant={windowType === "cumulative" ? "secondary" : "ghost"}
                onClick={() => setWindowType("cumulative")}
              >
                {t("Cumulative", "累计口径")}
              </Button>
              <Button
                type="button"
                size="xs"
                variant={windowType === "daily_delta" ? "secondary" : "ghost"}
                onClick={() => setWindowType("daily_delta")}
              >
                {t("Daily Delta", "日增口径")}
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {grants
                .filter((g) => g.status === "active")
                .map((g) => (
                  <Button
                    key={g.id}
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => void handleRevokeGrant(g.id)}
                  >
                    <ShieldOffIcon className="size-3" />
                    <span>
                      {t("Revoke", "撤权")} {PLATFORM_LABELS[g.platform] ?? g.platform}
                    </span>
                  </Button>
                ))}
            </div>
          </div>

          {digest ? (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {digest.by_platform.map((g) => (
                <div
                  key={`${g.platform}-${g.metric_scope}-${g.window_type}`}
                  className="rounded-md border border-border bg-card p-3 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium">{PLATFORM_LABELS[g.platform] ?? g.platform}</span>
                    <Badge variant="outline" className="text-[10px]">
                      {g.metric_scope}/{g.window_type}
                    </Badge>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-1 text-[11px]">
                    <span>
                      {t("Views", "播放")}: {fmtMetric(g.views_total)}
                    </span>
                    <span>
                      {t("Likes", "点赞")}: {fmtMetric(g.likes_total)}
                    </span>
                    <span>
                      {t("Comments", "评论")}: {fmtMetric(g.comments_total)}
                    </span>
                    <span>
                      {t("Samples", "样本")}: {g.sample_count}
                    </span>
                  </div>
                  {g.stale_count > 0 ? (
                    <Badge variant="secondary" className="mt-1.5 text-[10px]">
                      {t("Stale Data", "数据已过期")}
                    </Badge>
                  ) : null}
                  {g.low_sample_caveat ? (
                    <div className="mt-1 text-[10px] text-amber-600 dark:text-amber-400">
                      {g.low_sample_caveat}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}

          <div className="overflow-x-auto rounded-md border border-border bg-card">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border bg-muted/40 text-[11px] text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">{t("Platform", "平台")}</th>
                  <th className="px-3 py-2">{t("Title / Work", "作品")}</th>
                  <th className="px-3 py-2">{t("Date", "日期")}</th>
                  <th className="px-3 py-2">{t("Views", "播放")}</th>
                  <th className="px-3 py-2">{t("Likes", "点赞")}</th>
                  <th className="px-3 py-2">{t("Comments", "评论")}</th>
                  <th className="px-3 py-2">{t("Status", "状态")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {snapshots.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">
                      {t(
                        "No analytics snapshots recorded yet.",
                        "暂无采集数据快照（缺失值不会记为 0）。",
                      )}
                    </td>
                  </tr>
                ) : (
                  snapshots.map((s) => (
                    <tr key={s.id}>
                      <td className="px-3 py-2">{PLATFORM_LABELS[s.platform] ?? s.platform}</td>
                      <td className="px-3 py-2">{s.title || s.external_post_id}</td>
                      <td className="px-3 py-2 font-mono">{s.metric_date}</td>
                      <td className="px-3 py-2 font-mono">{fmtMetric(s.views)}</td>
                      <td className="px-3 py-2 font-mono">{fmtMetric(s.likes)}</td>
                      <td className="px-3 py-2 font-mono">{fmtMetric(s.comments)}</td>
                      <td className="px-3 py-2">
                        {s.is_stale ? (
                          <Badge variant="secondary" className="text-[10px]">
                            {t("Stale", "已过期")}
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="text-[10px]">
                            {t("Fresh", "最新")}
                          </Badge>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
}
