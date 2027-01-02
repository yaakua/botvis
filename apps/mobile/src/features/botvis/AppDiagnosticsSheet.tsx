import { resolveReceiptDisplayStatus } from "@t3tools/client-runtime/developer-center";
import type { EnvironmentId } from "@t3tools/contracts";
import { useCallback, useEffect, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Switch,
  TextInput,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { botvisMobileApi } from "./api";
import type {
  MobileAppDiagnosticIncidentSummary,
  MobileAppDiagnosticPreviewSnapshot,
  MobileAppDiagnosticReceiptRecord,
  MobileAppTelemetryPrivacyState,
} from "./developerCenter.types";
import { useBotvisMobileText } from "./i18n";

export interface AppDiagnosticsSheetProps {
  readonly visible: boolean;
  readonly mode: "report" | "privacy";
  readonly environmentId: EnvironmentId | null;
  readonly threadId?: string | undefined;
  readonly systemId?: string | undefined;
  readonly listingId?: string | undefined;
  readonly onClose: () => void;
}

export function AppDiagnosticsSheet(props: AppDiagnosticsSheetProps) {
  const { visible, mode, environmentId, threadId, systemId, listingId, onClose } = props;
  const t = useBotvisMobileText();

  const [incident, setIncident] = useState<MobileAppDiagnosticIncidentSummary | null>(null);
  const [snapshot, setSnapshot] = useState<MobileAppDiagnosticPreviewSnapshot | null>(null);
  const [includeDependencies, setIncludeDependencies] = useState(false);
  const [includeLogs, setIncludeLogs] = useState(false);
  const [userNote, setUserNote] = useState("");
  const [receipt, setReceipt] = useState<MobileAppDiagnosticReceiptRecord | null>(null);

  const [privacyState, setPrivacyState] = useState<MobileAppTelemetryPrivacyState | null>(null);
  const [receipts, setReceipts] = useState<MobileAppDiagnosticReceiptRecord[]>([]);
  const [confirmWithdrawRef, setConfirmWithdrawRef] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadReportPreview = useCallback(
    (opts: { includeDeps: boolean; includeLogs: boolean; note: string }, prevId?: string) => {
      if (!environmentId) return;
      setLoading(true);
      setError(null);
      if (prevId) {
        void botvisMobileApi.cancelDiagnosticPreview(environmentId, prevId).catch(() => {});
      }
      void botvisMobileApi
        .resolveBotStoreIncident(environmentId, {
          threadId,
          systemId,
          listingId,
        })
        .then((resolved) => {
          setIncident(resolved);
          if (!resolved.canReportToDeveloper || !resolved.incidentRef) {
            setSnapshot(null);
            setLoading(false);
            return;
          }
          return botvisMobileApi
            .createDiagnosticPreview(environmentId, {
              incidentRef: resolved.incidentRef,
              includeDependencies: opts.includeDeps,
              includeLogs: opts.includeLogs,
              userNote: opts.note,
            })
            .then((snap) => {
              setSnapshot(snap);
              setLoading(false);
            });
        })
        .catch((err) => {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        });
    },
    [environmentId, listingId, systemId, threadId],
  );

  const loadPrivacyAndReceipts = useCallback(() => {
    if (!environmentId) return;
    setLoading(true);
    setError(null);
    void Promise.all([
      botvisMobileApi.getBotStorePrivacy(environmentId),
      botvisMobileApi.listDiagnosticReceipts(environmentId),
    ])
      .then(([privacy, list]) => {
        setPrivacyState(privacy);
        setReceipts(list);
        setLoading(false);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });
  }, [environmentId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads incident preview or privacy/receipt state when modal opens
  useEffect(() => {
    if (!visible || !environmentId) return;
    const timer = setTimeout(() => {
      setReceipt(null);
      setConfirmWithdrawRef(null);
      setError(null);
      if (mode === "report") {
        setIncludeDependencies(false);
        setIncludeLogs(false);
        setUserNote("");
        loadReportPreview({ includeDeps: false, includeLogs: false, note: "" });
      } else {
        loadPrivacyAndReceipts();
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [environmentId, loadPrivacyAndReceipts, loadReportPreview, mode, visible]);

  const handleClose = () => {
    if (mode === "report" && environmentId && snapshot && !receipt) {
      void botvisMobileApi
        .cancelDiagnosticPreview(environmentId, snapshot.snapshotId)
        .catch(() => {});
    }
    onClose();
  };

  const handleConfirmSubmit = () => {
    if (!environmentId || !snapshot || busyId) return;
    setBusyId("submit");
    setError(null);
    void botvisMobileApi
      .confirmDiagnosticPreview(environmentId, snapshot.snapshotId)
      .then((saved) => {
        setReceipt(saved);
        setBusyId(null);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
        setBusyId(null);
      });
  };

  const handleTogglePrivacy = (
    targetListingId: string,
    nextEnabled: boolean,
    expectedConsentEpoch?: number,
  ) => {
    if (!environmentId || busyId) return;
    setBusyId(`privacy:${targetListingId}`);
    setError(null);
    void botvisMobileApi
      .updateBotStoreListingPrivacy(
        environmentId,
        targetListingId,
        nextEnabled,
        expectedConsentEpoch,
      )
      .then((updated) => {
        setPrivacyState(updated);
        setBusyId(null);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
        setBusyId(null);
      });
  };

  const handleRefreshReceipt = (receiptRef: string) => {
    if (!environmentId || busyId) return;
    setBusyId(receiptRef);
    setError(null);
    void botvisMobileApi
      .refreshDiagnosticReceipt(environmentId, receiptRef)
      .then((updated) => {
        setReceipts((prev) =>
          prev.map((item) => (item.receiptRef === receiptRef ? updated : item)),
        );
        setBusyId(null);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
        setBusyId(null);
      });
  };

  const handleWithdrawReceipt = (receiptRef: string) => {
    if (!environmentId || busyId) return;
    setBusyId(receiptRef);
    setError(null);
    void botvisMobileApi
      .withdrawDiagnosticReceipt(environmentId, receiptRef)
      .then((updated) => {
        setReceipts((prev) =>
          prev.map((item) => (item.receiptRef === receiptRef ? updated : item)),
        );
        setConfirmWithdrawRef(null);
        setBusyId(null);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
        setBusyId(null);
      });
  };

  const receiptStatusLabel = (item: MobileAppDiagnosticReceiptRecord): string => {
    const display = resolveReceiptDisplayStatus(item);
    switch (display) {
      case "withdrawn":
        return t("Withdrawn", "已撤回");
      case "receipt_expired":
        return t("Receipt expired", "回执已过期");
      case "detail_expired":
        return t("Sample expired", "样本已过期");
      case "sync_error":
        return t("Sync unavailable", "暂无法同步");
      case "resolved_update_available":
      case "resolved":
        return item.resolvedVersion
          ? t(`Fixed in v${item.resolvedVersion}`, `已在 v${item.resolvedVersion} 修复`)
          : t("Resolved", "已解决");
      case "investigating":
        return t("Investigating", "排查中");
      case "ignored":
        return t("Ignored", "已忽略");
      default:
        return t("Submitted", "已提交");
    }
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle={Platform.OS === "ios" ? "pageSheet" : "fullScreen"}
      onRequestClose={handleClose}
    >
      <SafeAreaProvider style={{ flex: 1 }}>
        <View className="flex-1 bg-screen">
          <SafeAreaView
            edges={Platform.OS === "ios" ? ["bottom"] : ["top", "bottom"]}
            style={{ flex: 1 }}
          >
            <KeyboardAvoidingView
              className="flex-1"
              behavior={Platform.OS === "ios" ? "padding" : undefined}
            >
              <View className="flex-row items-center justify-between border-b border-border-subtle px-4 py-3">
                <Text textRole="headline" className="font-t3-bold text-foreground">
                  {mode === "report"
                    ? t("Report Issue to Developer", "向开发者上报问题（已保护隐私）")
                    : t("App Reports & Stats Privacy", "应用诊断与隐私")}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("Close", "关闭")}
                  hitSlop={10}
                  onPress={handleClose}
                  className="size-8 items-center justify-center rounded-full bg-subtle"
                >
                  <SymbolView name="xmark" size={14} tintColorClassName="accent-icon" />
                </Pressable>
              </View>

              <ScrollView
                className="flex-1"
                contentContainerClassName="gap-4 p-4 pb-8"
                keyboardShouldPersistTaps="handled"
              >
                {!environmentId ? (
                  <Text textRole="footnote" className="text-foreground-muted">
                    {t("Connect a Botvis host first.", "请先连接一台 Botvis 主机。")}
                  </Text>
                ) : null}

                {error ? (
                  <View className="rounded-xl border border-red-500/30 bg-red-500/10 p-3">
                    <Text textRole="footnote" className="text-red-500">
                      {error}
                    </Text>
                  </View>
                ) : null}

                {loading && !snapshot && !privacyState ? (
                  <View className="items-center py-8">
                    <AppActivityIndicator />
                  </View>
                ) : null}

                {mode === "report" ? (
                  receipt ? (
                    <View className="gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4">
                      <View className="flex-row items-center gap-2">
                        <SymbolView
                          name="checkmark.circle"
                          size={18}
                          tintColorClassName="accent-primary-text"
                        />
                        <Text textRole="headline" className="font-t3-bold text-foreground">
                          {t("Issue report submitted", "问题诊断报告已提交")}
                        </Text>
                      </View>
                      <Text textRole="footnote" className="text-foreground-muted">
                        {t(
                          "Receipt saved locally in Secret Vault. Track status or withdraw anytime from App Reports & Privacy.",
                          "回执已安全保存在本机密钥库，可随时在「应用诊断与隐私」刷新修复进展或撤回样本。",
                        )}
                      </Text>
                      <Text textRole="caption" className="font-mono text-foreground-muted">
                        {receipt.reportId}
                      </Text>
                      <Button tone="primary" label={t("Done", "完成")} onPress={handleClose} />
                    </View>
                  ) : incident && !incident.canReportToDeveloper ? (
                    <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-4">
                      <Text textRole="headline" className="font-t3-semibold text-foreground">
                        {t("Not reportable to app developer", "当前问题不支持上报给应用开发者")}
                      </Text>
                      <Text textRole="footnote" className="text-foreground-muted">
                        {incident.disallowReason ??
                          t(
                            "This error does not belong to an installed store AI app.",
                            "该异常不属于已安装的商店 AI 应用。",
                          )}
                      </Text>
                    </View>
                  ) : snapshot ? (
                    <>
                      <View className="gap-1 rounded-2xl border border-border-subtle bg-card p-3.5">
                        <Text textRole="headline" className="font-t3-bold text-foreground">
                          {snapshot.appName}
                        </Text>
                        <Text textRole="caption" className="text-foreground-muted">
                          {t("Publisher", "发布者")}: {snapshot.publisherName} ·{" "}
                          {snapshot.environmentLabel}
                        </Text>
                        <Text textRole="caption" className="text-foreground-muted">
                          {t(
                            `Detail kept ${snapshot.detailRetentionDays}d, receipt ${snapshot.receiptRetentionDays}d.`,
                            `样本保留 ${snapshot.detailRetentionDays} 天，回执保留 ${snapshot.receiptRetentionDays} 天。`,
                          )}
                        </Text>
                      </View>

                      <View className="gap-3 rounded-2xl border border-border-subtle bg-card p-3.5">
                        <View className="flex-row items-center justify-between gap-3">
                          <View className="min-w-0 flex-1">
                            <Text textRole="footnote" className="font-t3-medium text-foreground">
                              {t("Include dependency states", "附带依赖健康状态（仅枚举）")}
                            </Text>
                          </View>
                          <Switch
                            value={includeDependencies}
                            onValueChange={(next) => {
                              setIncludeDependencies(next);
                              void loadReportPreview(
                                { includeDeps: next, includeLogs, note: userNote },
                                snapshot.snapshotId,
                              );
                            }}
                          />
                        </View>
                        <View className="flex-row items-center justify-between gap-3">
                          <View className="min-w-0 flex-1">
                            <Text textRole="footnote" className="font-t3-medium text-foreground">
                              {t(
                                "Include privacy-safe error logs",
                                "附带最近的问题日志（已隐藏隐私）",
                              )}
                            </Text>
                          </View>
                          <Switch
                            value={includeLogs}
                            onValueChange={(next) => {
                              setIncludeLogs(next);
                              void loadReportPreview(
                                {
                                  includeDeps: includeDependencies,
                                  includeLogs: next,
                                  note: userNote,
                                },
                                snapshot.snapshotId,
                              );
                            }}
                          />
                        </View>
                        <View className="gap-1.5">
                          <Text textRole="footnote" className="font-t3-medium text-foreground">
                            {t("Optional note (max 500 chars)", "补充说明（选填，最多 500 字）")}
                          </Text>
                          <TextInput
                            value={userNote}
                            onChangeText={setUserNote}
                            maxLength={500}
                            multiline
                            onEndEditing={() => {
                              void loadReportPreview(
                                {
                                  includeDeps: includeDependencies,
                                  includeLogs,
                                  note: userNote,
                                },
                                snapshot.snapshotId,
                              );
                            }}
                            placeholder={t(
                              "Briefly describe what you clicked before the failure...",
                              "简单描述触发失败前的操作步骤...",
                            )}
                            className="min-h-[72px] rounded-xl border border-border-subtle bg-screen px-3 py-2 text-[13px] text-foreground"
                          />
                        </View>
                      </View>

                      <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5">
                        <View className="flex-row items-center justify-between">
                          <Text textRole="footnote" className="font-t3-semibold text-foreground">
                            {t("Report content to send", "即将发送的诊断内容（已隐藏隐私）")}
                          </Text>
                          <Text textRole="micro" className="font-mono text-foreground-muted">
                            {snapshot.byteLength} / {snapshot.maxByteLength} B
                          </Text>
                        </View>
                        <ScrollView horizontal className="max-h-56 rounded-xl bg-screen p-2.5">
                          <Text textRole="micro" selectable className="font-mono text-foreground">
                            {JSON.stringify(snapshot.payload, null, 2)}
                          </Text>
                        </ScrollView>
                        {snapshot.omittedReasons.length > 0 ? (
                          <Text textRole="micro" className="text-foreground-muted">
                            {t("Hidden or omitted for privacy: ", "已隐藏或未包含的隐私项：")}
                            {snapshot.omittedReasons.join(", ")}
                          </Text>
                        ) : null}
                      </View>

                      <View className="flex-row gap-2.5">
                        <View className="flex-1">
                          <Button
                            tone="secondary"
                            fullWidth
                            label={t("Cancel", "取消")}
                            onPress={handleClose}
                          />
                        </View>
                        <View className="flex-1">
                          <Button
                            tone="primary"
                            fullWidth
                            disabled={loading || busyId === "submit"}
                            label={
                              busyId === "submit"
                                ? t("Sending...", "发送中...")
                                : t("Confirm & Send", "确认发送")
                            }
                            onPress={() => void handleConfirmSubmit()}
                          />
                        </View>
                      </View>
                    </>
                  ) : null
                ) : (
                  <>
                    {/* Privacy switches */}
                    <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5">
                      <View className="flex-row items-center justify-between">
                        <Text textRole="headline" className="font-t3-bold text-foreground">
                          {t("App Usage Statistics", "AI 应用使用统计授权")}
                        </Text>
                        <Pressable
                          onPress={() => void loadPrivacyAndReceipts()}
                          className="rounded-lg bg-subtle px-2.5 py-1"
                        >
                          <Text textRole="micro" className="font-t3-medium text-foreground">
                            {t("Refresh", "刷新")}
                          </Text>
                        </Pressable>
                      </View>
                      {privacyState?.orgPolicyDisabled ? (
                        <Text textRole="caption" className="text-amber-500">
                          {privacyState.disabledReason ??
                            t("Disabled by organization policy.", "已被组织策略关闭。")}
                        </Text>
                      ) : null}
                      {privacyState && privacyState.listings.length === 0 ? (
                        <Text textRole="footnote" className="text-foreground-muted">
                          {t("No store AI apps installed yet.", "当前暂无已安装的商店 AI 应用。")}
                        </Text>
                      ) : (
                        privacyState?.listings.map((item) => (
                          <View
                            key={item.listingId}
                            className="flex-row items-center justify-between gap-3 border-t border-border-subtle pt-2.5"
                          >
                            <View className="min-w-0 flex-1 gap-0.5">
                              <Text
                                textRole="footnote"
                                className="font-t3-semibold text-foreground"
                              >
                                {item.appName} v{item.version}
                              </Text>
                              <Text textRole="micro" className="text-foreground-muted">
                                {t(
                                  `Pending: ${item.pendingEventCount}`,
                                  `待上报事件：${item.pendingEventCount}`,
                                )}
                              </Text>
                            </View>
                            <Switch
                              value={item.enabled}
                              disabled={
                                Boolean(privacyState.orgPolicyDisabled) ||
                                busyId === `privacy:${item.listingId}`
                              }
                              onValueChange={(next) =>
                                void handleTogglePrivacy(item.listingId, next, item.consentEpoch)
                              }
                            />
                          </View>
                        ))
                      )}
                    </View>

                    {/* Diagnostic Receipts */}
                    <View className="gap-2.5 rounded-2xl border border-border-subtle bg-card p-3.5">
                      <Text textRole="headline" className="font-t3-bold text-foreground">
                        {t("My Diagnostic Receipts", "我的诊断回执")}
                      </Text>
                      {receipts.length === 0 ? (
                        <Text textRole="footnote" className="text-foreground-muted">
                          {t("No submitted reports yet.", "暂无已提交的诊断回执。")}
                        </Text>
                      ) : (
                        receipts.map((item) => {
                          const display = resolveReceiptDisplayStatus(item);
                          const canWithdraw =
                            !item.withdrawnAt &&
                            !item.detailExpired &&
                            display !== "receipt_expired";
                          const canRefresh = !item.withdrawnAt && display !== "receipt_expired";
                          const busy = busyId === item.receiptRef;
                          return (
                            <View
                              key={item.receiptRef}
                              className="gap-2 border-t border-border-subtle pt-2.5"
                            >
                              <View className="flex-row items-center justify-between gap-2">
                                <Text
                                  textRole="footnote"
                                  className="font-t3-semibold text-foreground"
                                >
                                  {item.appName} v{item.appVersion}
                                </Text>
                                <Text textRole="micro" className="font-t3-medium text-primary-text">
                                  {receiptStatusLabel(item)}
                                </Text>
                              </View>
                              <Text textRole="micro" className="font-mono text-foreground-muted">
                                {item.code} · {item.reportId}
                              </Text>
                              <View className="flex-row flex-wrap gap-2">
                                {canRefresh ? (
                                  <Button
                                    size="compact"
                                    tone="secondary"
                                    disabled={busy}
                                    label={t("Refresh Status", "刷新状态")}
                                    onPress={() => void handleRefreshReceipt(item.receiptRef)}
                                  />
                                ) : null}
                                {canWithdraw ? (
                                  confirmWithdrawRef === item.receiptRef ? (
                                    <>
                                      <Button
                                        size="compact"
                                        tone="danger"
                                        disabled={busy}
                                        label={t("Confirm Withdraw", "确认撤回")}
                                        onPress={() => void handleWithdrawReceipt(item.receiptRef)}
                                      />
                                      <Button
                                        size="compact"
                                        tone="text"
                                        label={t("Cancel", "取消")}
                                        onPress={() => setConfirmWithdrawRef(null)}
                                      />
                                    </>
                                  ) : (
                                    <Button
                                      size="compact"
                                      tone="text"
                                      disabled={busy}
                                      label={t("Withdraw Sample", "撤回样本")}
                                      onPress={() => setConfirmWithdrawRef(item.receiptRef)}
                                    />
                                  )
                                ) : null}
                              </View>
                            </View>
                          );
                        })
                      )}
                    </View>
                  </>
                )}
              </ScrollView>
            </KeyboardAvoidingView>
          </SafeAreaView>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}
