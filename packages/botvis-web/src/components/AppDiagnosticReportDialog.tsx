import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type {
  AppDiagnosticIncidentSummary,
  AppDiagnosticPreviewSnapshot,
  AppDiagnosticReceiptRecord,
} from "@botvis/contracts";
import { AlertTriangleIcon, CheckCircle2Icon, ShieldCheckIcon, XIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  closeBotvisAppDiagnosticModal,
  useBotvisApi,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";

export function formatOmittedReason(reason: string, t: (en: string, zh: string) => string): string {
  switch (reason) {
    case "logs_not_selected":
      return t("Logs not selected", "未勾选日志");
    case "dependencies_not_selected":
      return t("Dependencies not selected", "未勾选依赖状态");
    case "user_note_empty":
      return t("No note added", "未填写备注");
    case "no_attributable_log_buffer":
      return t("No attributable log buffer", "无归属日志缓存");
    case "no_dependency_snapshot":
      return t("No dependency snapshot", "无依赖快照");
    case "personal_paths_redacted":
      return t("Personal paths hidden", "已隐藏个人路径");
    case "workspace_paths_redacted":
      return t("Workspace paths hidden", "已隐藏工作区路径");
    case "cookies_redacted":
      return t("Cookies hidden", "已隐藏登录 Cookie");
    case "auth_headers_redacted":
      return t("Auth headers hidden", "已隐藏认证信息");
    case "secret_refs_redacted":
      return t("Secret refs hidden", "已隐藏密钥引用");
    case "tokens_redacted":
      return t("Tokens hidden", "已隐藏登录令牌");
    case "urls_redacted":
      return t("URLs hidden", "已隐藏完整网址");
    case "internal_urls_redacted":
      return t("Internal URLs hidden", "已隐藏内网地址");
    case "internal_ips_redacted":
      return t("Private IPs hidden", "已隐藏本机/内网 IP");
    case "emails_redacted":
      return t("Emails hidden", "已隐藏邮箱");
    case "phone_numbers_redacted":
      return t("Phone numbers hidden", "已隐藏手机号");
    case "sql_identifiers_redacted":
      return t("Database queries hidden", "已隐藏数据库查询语句");
    default:
      return reason;
  }
}

export function AppDiagnosticReportDialog() {
  const { appDiagnosticModalTarget } = useBotvisStore();
  if (!appDiagnosticModalTarget) return null;
  const targetKey = JSON.stringify(appDiagnosticModalTarget);
  return <AppDiagnosticReportDialogContent key={targetKey} target={appDiagnosticModalTarget} />;
}

function AppDiagnosticReportDialogContent({
  target: appDiagnosticModalTarget,
}: {
  readonly target: NonNullable<ReturnType<typeof useBotvisStore>["appDiagnosticModalTarget"]>;
}) {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const t = useBotvisText();

  const [incident, setIncident] = useState<AppDiagnosticIncidentSummary | null>(null);
  const [snapshot, setSnapshot] = useState<AppDiagnosticPreviewSnapshot | null>(null);
  const [includeDependencies, setIncludeDependencies] = useState(false);
  const [includeLogs, setIncludeLogs] = useState(false);
  const [userNote, setUserNote] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<AppDiagnosticReceiptRecord | null>(null);

  const loadIncidentAndPreview = useCallback(
    async (
      target: NonNullable<ReturnType<typeof useBotvisStore>["appDiagnosticModalTarget"]>,
      opts: { includeDeps: boolean; includeLogs: boolean; note: string },
      previousSnapshotId?: string | null,
    ) => {
      setLoading(true);
      setError(null);
      try {
        if (previousSnapshotId) {
          void api.cancelDiagnosticPreview(previousSnapshotId).catch(() => {});
        }
        const resolved = await api.resolveBotStoreIncident(target);
        setIncident(resolved);
        if (!resolved.canReportToDeveloper || !resolved.incidentRef) {
          setSnapshot(null);
          return;
        }
        const snap = await api.createDiagnosticPreview({
          incidentRef: resolved.incidentRef,
          includeDependencies: opts.includeDeps,
          includeLogs: opts.includeLogs,
          userNote: opts.note,
        });
        setSnapshot(snap);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : t("Failed to generate diagnostic preview", "生成诊断预览失败"),
        );
      } finally {
        setLoading(false);
      }
    },
    [api, t],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads initial sanitized diagnostic preview when dialog opens
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const resolved = await api.resolveBotStoreIncident(appDiagnosticModalTarget);
        if (cancelled) return;
        setIncident(resolved);
        if (!resolved.canReportToDeveloper || !resolved.incidentRef) {
          setSnapshot(null);
          return;
        }
        const snap = await api.createDiagnosticPreview({
          incidentRef: resolved.incidentRef,
          includeDependencies: false,
          includeLogs: false,
          userNote: "",
        });
        if (cancelled) return;
        setSnapshot(snap);
      } catch (err) {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : t("Failed to generate diagnostic preview", "生成诊断预览失败"),
        );
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, appDiagnosticModalTarget, t]);

  const handleClose = () => {
    if (snapshot) {
      void api.cancelDiagnosticPreview(snapshot.snapshotId).catch(() => {});
    }
    closeBotvisAppDiagnosticModal();
  };

  const regenerate = (next: { includeDeps: boolean; includeLogs: boolean; note: string }) => {
    if (!appDiagnosticModalTarget) return;
    void loadIncidentAndPreview(appDiagnosticModalTarget, next, snapshot?.snapshotId);
  };

  const handleConfirm = async () => {
    if (!snapshot || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const saved = await api.confirmDiagnosticPreview(snapshot.snapshotId);
      setReceipt(saved);
      setSnapshot(null);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t(
              "Could not confirm report delivery. Retry safely with this preview.",
              "尚未确认送达，可用当前预览安全重试。",
            ),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      data-testid="app-diagnostic-dialog"
    >
      <div className="flex max-h-[88dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <div className="flex items-center gap-2">
            <ShieldCheckIcon className="size-4 text-primary" />
            <h2 className="text-sm font-semibold text-foreground">
              {t("Report Issue to App Developer", "向应用开发者上报问题（已保护隐私）")}
            </h2>
          </div>
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={handleClose}
            aria-label={t("Close", "关闭")}
          >
            <XIcon className="size-4" />
          </Button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
          {receipt ? (
            <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
              <div className="flex items-center gap-2 font-semibold text-emerald-700 dark:text-emerald-300">
                <CheckCircle2Icon className="size-4" />
                <span>{t("Diagnostic report submitted", "问题诊断报告已送达")}</span>
              </div>
              <p className="text-muted-foreground">
                {t(
                  "Receipt saved locally. You can track fix status or withdraw this report anytime from My Feedback.",
                  "回执已保存（凭据存入加密密钥库）。你可以随时在「我的反馈」查看处理状态或撤回报告。",
                )}
              </p>
              <div className="font-mono text-[11px] text-foreground">ID: {receipt.reportId}</div>
              <div className="flex justify-end gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    closeBotvisAppDiagnosticModal();
                    void navigate({
                      to: "/$",
                      params: { _splat: "feedback" },
                      search: { tab: "app-reports" } as never,
                    });
                  }}
                >
                  {t("Open My Feedback", "查看我的回执")}
                </Button>
                <Button size="sm" onClick={handleClose}>
                  {t("Done", "完成")}
                </Button>
              </div>
            </div>
          ) : loading && !snapshot ? (
            <div className="py-10 text-center text-muted-foreground">
              {t("Preparing privacy-safe report preview...", "正在生成隐私保护诊断预览...")}
            </div>
          ) : incident && !incident.canReportToDeveloper ? (
            <div className="space-y-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
              <div className="flex items-center gap-2 font-semibold text-amber-800 dark:text-amber-300">
                <AlertTriangleIcon className="size-4" />
                <span>
                  {t(
                    "This error cannot be sent to a third-party app author",
                    "此错误无法发送给第三方应用作者",
                  )}
                </span>
              </div>
              <p className="text-muted-foreground">
                {t(
                  "Platform issues, detached packs, or unattributed errors stay local and should be sent to Botvis Platform Feedback instead.",
                  "平台故障、已脱离关联的应用包或归属不明的异常仅留在本地，建议改用 Botvis 平台反馈。",
                )}
              </p>
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="outline" onClick={handleClose}>
                  {t("Cancel", "取消")}
                </Button>
                <Button
                  size="sm"
                  onClick={() => {
                    closeBotvisAppDiagnosticModal();
                    void navigate({ to: "/$", params: { _splat: "feedback" } });
                  }}
                >
                  {t("Open Platform Feedback", "前往平台反馈")}
                </Button>
              </div>
            </div>
          ) : snapshot ? (
            <>
              <div className="grid grid-cols-2 gap-2 rounded-xl border border-border bg-muted/30 p-3">
                <div>
                  <div className="text-[11px] text-muted-foreground">{t("App", "应用")}</div>
                  <div className="font-medium text-foreground">
                    {snapshot.appName} (v{snapshot.payload.appVersion})
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">
                    {t("Recipient", "接收方")}
                  </div>
                  <div className="font-medium text-foreground">{snapshot.publisherName}</div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">
                    {t("Environment", "运行环境")}
                  </div>
                  <div className="font-medium text-foreground">
                    {snapshot.environmentLabel}
                    {snapshot.isRemoteEnvironment ? ` (${t("Remote", "远程环境")})` : ""}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">
                    {t("Retention", "保留期")}
                  </div>
                  <div className="font-medium text-foreground">
                    {t(
                      `${snapshot.detailRetentionDays}d detail / ${snapshot.receiptRetentionDays}d receipt`,
                      `明细 ${snapshot.detailRetentionDays} 天 / 回执 ${snapshot.receiptRetentionDays} 天`,
                    )}
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={includeDependencies}
                    disabled={!incident?.hasDependencies || loading}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setIncludeDependencies(next);
                      regenerate({ includeDeps: next, includeLogs, note: userNote });
                    }}
                  />
                  <span className={!incident?.hasDependencies ? "text-muted-foreground" : ""}>
                    {t(
                      "Include controlled dependency readiness status",
                      "包含受控依赖就绪状态（默认不勾选）",
                    )}
                    {!incident?.hasDependencies ? ` (${t("Unavailable", "暂无可用快照")})` : ""}
                  </span>
                </label>

                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={includeLogs}
                    disabled={!incident?.hasLogBuffer || loading}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setIncludeLogs(next);
                      regenerate({
                        includeDeps: includeDependencies,
                        includeLogs: next,
                        note: userNote,
                      });
                    }}
                  />
                  <span className={!incident?.hasLogBuffer ? "text-muted-foreground" : ""}>
                    {t(
                      "Include privacy-safe error logs from this run (max 80 lines)",
                      "附带本次运行的问题日志（已自动隐藏隐私，默认不勾选，最多 80 行）",
                    )}
                    {!incident?.hasLogBuffer ? ` (${t("No log buffer", "无本次执行日志")})` : ""}
                  </span>
                </label>
              </div>

              <div className="space-y-1">
                <label className="font-medium text-foreground">
                  {t(
                    "Optional note (max 500 chars, private info hidden automatically)",
                    "补充说明（选填，最多 500 字，自动隐藏敏感信息）",
                  )}
                </label>
                <div className="flex gap-2">
                  <textarea
                    value={userNote}
                    maxLength={500}
                    rows={2}
                    onChange={(e) => setUserNote(e.target.value)}
                    placeholder={t(
                      "Describe briefly what action triggered the error...",
                      "简要说明触发报错的操作步骤...",
                    )}
                    className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:ring-2 focus:ring-ring"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={loading}
                    onClick={() =>
                      regenerate({
                        includeDeps: includeDependencies,
                        includeLogs,
                        note: userNote,
                      })
                    }
                  >
                    {t("Refresh Preview", "刷新预览")}
                  </Button>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-foreground">
                    {t("Exact payload to be sent", "实际发送内容（所见即所得）")}
                  </span>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {snapshot.byteLength} / {snapshot.maxByteLength} B
                  </span>
                </div>
                <pre
                  data-testid="diagnostic-payload-preview"
                  className="max-h-56 overflow-auto rounded-xl border border-border bg-muted/50 p-3 font-mono text-[11px] whitespace-pre-wrap break-all text-foreground"
                >
                  {JSON.stringify(snapshot.payload, null, 2)}
                </pre>
                {snapshot.omittedReasons.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {snapshot.omittedReasons.map((r) => (
                      <Badge key={r} variant="secondary" size="sm">
                        {formatOmittedReason(r, t)}
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </div>
            </>
          ) : null}

          {error ? (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive">
              {error}
            </div>
          ) : null}
        </div>

        {!receipt && snapshot ? (
          <div className="flex items-center justify-between border-t border-border px-5 py-3">
            <span className="text-[11px] text-muted-foreground">
              {t("Can be withdrawn anytime in My Feedback", "提交后可随时在「我的反馈」撤回")}
            </span>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={handleClose} disabled={submitting}>
                {t("Cancel", "取消")}
              </Button>
              <Button
                size="sm"
                onClick={() => void handleConfirm()}
                disabled={submitting || loading}
                data-testid="diagnostic-confirm-send"
              >
                {submitting
                  ? t("Sending...", "发送中...")
                  : t("Confirm & Send Report", "确认并发送诊断")}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
