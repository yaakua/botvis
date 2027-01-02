import { useCallback, useMemo, useRef, useState } from "react";
import {
  AlertTriangleIcon,
  BrainIcon,
  CheckIcon,
  DatabaseBackupIcon,
  DownloadIcon,
  FileTextIcon,
  KeyRoundIcon,
  LockIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import type {
  ApprovalRequest,
  AuditRecord,
  BackupBundle,
  BotMemoryEntry,
  BotMemoryRecallMode,
  BotMemoryScope,
  RestoreReport,
  RiskLevel,
} from "@botvis/contracts";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { AnimatedNumber, SlidingTabIndicator } from "~/components/ui/motion";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";

import type { ProjectionsRebuildResponse } from "../api.ts";
import { AppTelemetryPrivacyCard } from "../components/AppTelemetryPrivacyCard.tsx";
import { BotvisLanguageSettingCard } from "../components/BotvisLanguageSettingCard.tsx";
import { BotvisShell } from "../components/BotvisShell.tsx";
import {
  MemoryOrganizationFields,
  MemoryTopicLabels,
  useMemoryOrganization,
  useMemoryTopicFilter,
} from "../components/MemoryTopics.tsx";
import { MemoryRecallBadge, MemoryRecallField } from "../components/MemoryRecall.tsx";
import { ApprovalStatusBadge, RiskLevelBadge } from "../components/StatusBadges.tsx";
import {
  bumpBotvisEventVersion,
  openBotvisTaskDrawer,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { formatShortTimestamp } from "../sorting.ts";
import { BotvisAccountsContent } from "./BotvisAccountsView.tsx";

type OpsTab = "approvals" | "audit" | "memory" | "backup" | "accounts";

const ALL_SCOPES_SENTINEL = "__all__";
const MEMORY_SCOPES: ReadonlyArray<BotMemoryScope> = ["global", "project", "task", "conversation"];

function riskAccentBarClass(level: RiskLevel, pending: boolean): string {
  if (!pending) return "bg-border";
  switch (level) {
    case "critical":
    case "high":
      return "bg-[#E54826] dark:bg-[#FF5A36]";
    case "medium":
      return "bg-amber-500 dark:bg-amber-400";
    default:
      return "bg-muted-foreground/40";
  }
}

export function BotvisApprovalsAndOpsContent({
  defaultTab = "approvals",
}: {
  readonly defaultTab?: OpsTab;
}) {
  const activeEnvironmentId = useBotvisEnvironmentId();
  const api = useBotvisApi(activeEnvironmentId);
  const t = useBotvisText();

  const [tab, setTab] = useState<OpsTab>(defaultTab);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [auditRecords, setAuditRecords] = useState<AuditRecord[]>([]);
  const [memories, setMemories] = useState<BotMemoryEntry[]>([]);
  const topicFilter = useMemoryTopicFilter(memories);
  const organization = useMemoryOrganization();
  const [approvalNotes, setApprovalNotes] = useState<Record<string, string>>({});

  const [auditQuery, setAuditQuery] = useState("");
  const [memoryScopeFilter, setMemoryScopeFilter] = useState<BotMemoryScope | "">("");
  const [memoryBotId, setMemoryBotId] = useState("supervisor");
  const [memoryScope, setMemoryScope] = useState<BotMemoryScope>("global");
  const [memoryContentRef, setMemoryContentRef] = useState("");
  const [memoryContent, setMemoryContent] = useState("");
  const [memoryLocked, setMemoryLocked] = useState(false);
  const [memoryRecallMode, setMemoryRecallMode] = useState<BotMemoryRecallMode>("auto");

  const [rebuildResult, setRebuildResult] = useState<ProjectionsRebuildResponse | null>(null);
  const [exportedBundle, setExportedBundle] = useState<BackupBundle | null>(null);
  const [restoreJson, setRestoreJson] = useState("");
  const [restoreReport, setRestoreReport] = useState<RestoreReport | null>(null);

  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadVersion = useRef(0);
  const loadAll = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoading(true);
    setError(null);
    try {
      const [approvalList, auditList, memoryList] = await Promise.all([
        api.listApprovals().catch(() => [] as ApprovalRequest[]),
        api.listAuditRecords({ limit: 100 }).catch(() => [] as AuditRecord[]),
        api
          .listMemories({ scope: memoryScopeFilter || undefined })
          .catch(() => [] as BotMemoryEntry[]),
      ]);
      if (version !== loadVersion.current) return;
      setApprovals(approvalList);
      setAuditRecords(auditList);
      setMemories(memoryList);
    } catch (err) {
      if (version !== loadVersion.current) return;
      setError(err instanceof Error ? err.message : "Failed to load governance & operations data");
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }, [api, memoryScopeFilter]);

  useBotvisRefreshEffect(loadAll, activeEnvironmentId);

  const handleDecideApproval = async (approvalId: string, decision: "approved" | "rejected") => {
    setBusyKey(`decide:${approvalId}`);
    setError(null);
    try {
      await api.decideApproval(approvalId, {
        decision,
        note: approvalNotes[approvalId]?.trim() ?? "",
      });
      bumpBotvisEventVersion();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to decide approval");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveMemory = async (event: React.FormEvent) => {
    event.preventDefault();
    if (organization.invalid || (!memoryContentRef.trim() && !memoryContent.trim())) return;
    setBusyKey("save-memory");
    setError(null);
    try {
      await api.saveMemory({
        botId: memoryBotId.trim() || "supervisor",
        scope: memoryScope,
        contentRef: memoryContentRef.trim() || `inline:${Date.now()}`,
        content: memoryContent.trim() || undefined,
        userLocked: memoryLocked,
        recallMode: memoryRecallMode,
        ...organization.patch,
      });
      setMemoryContentRef("");
      setMemoryContent("");
      setMemoryLocked(false);
      setMemoryRecallMode("auto");
      organization.reset();
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save bot memory entry");
    } finally {
      setBusyKey(null);
    }
  };

  const handleRebuildProjections = async () => {
    setBusyKey("rebuild");
    setError(null);
    try {
      const res = await api.rebuildProjections();
      setRebuildResult(res);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to rebuild projections");
    } finally {
      setBusyKey(null);
    }
  };

  const handleExportBackup = async () => {
    setBusyKey("export");
    setError(null);
    try {
      const bundle = await api.exportBackup();
      setExportedBundle(bundle);
      if (typeof window !== "undefined" && typeof Blob !== "undefined") {
        const filename = `botvis-backup-${new Date().toISOString().slice(0, 10)}.json`;
        const serialized = JSON.stringify(bundle, null, 2);
        const desktop = (
          window as {
            desktopBridge?: {
              saveMedia?: (input: {
                name: string;
                data: Uint8Array;
                mimeType?: string;
              }) => Promise<unknown>;
            };
          }
        ).desktopBridge;
        if (desktop?.saveMedia) {
          await desktop.saveMedia({
            name: filename,
            data: new TextEncoder().encode(serialized),
            mimeType: "application/json",
          });
        } else {
          const blob = new Blob([serialized], { type: "application/json" });
          const url = URL.createObjectURL(blob);
          const anchor = document.createElement("a");
          anchor.href = url;
          anchor.download = filename;
          anchor.rel = "noopener";
          anchor.style.display = "none";
          document.body?.append(anchor);
          anchor.click();
          anchor.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to export backup");
    } finally {
      setBusyKey(null);
    }
  };

  const handleRestoreBackup = async () => {
    if (!restoreJson.trim()) return;
    setBusyKey("restore");
    setError(null);
    try {
      const parsed = JSON.parse(restoreJson) as BackupBundle;
      if (parsed.format !== "botvis-backup-v1") {
        throw new Error(
          `Unsupported backup format '${String(parsed.format)}' (expected botvis-backup-v1).`,
        );
      }
      const report = await api.restoreBackup(parsed);
      setRestoreReport(report);
      bumpBotvisEventVersion();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to restore backup bundle");
    } finally {
      setBusyKey(null);
    }
  };

  const filteredAudit = useMemo(() => {
    const q = auditQuery.trim().toLowerCase();
    if (!q) return auditRecords;
    return auditRecords.filter(
      (record) =>
        record.actor.toLowerCase().includes(q) ||
        record.action.toLowerCase().includes(q) ||
        (record.projectId ?? "").toLowerCase().includes(q) ||
        (record.result ?? "").toLowerCase().includes(q),
    );
  }, [auditQuery, auditRecords]);

  const pendingApprovals = approvals.filter((a) => a.status === "pending");

  const formatMemoryScope = (scope: BotMemoryScope): string => {
    switch (scope) {
      case "global":
        return t("Global", "全局");
      case "project":
        return t("Project", "项目");
      case "task":
        return t("Task", "任务");
      case "conversation":
        return t("Conversation", "会话");
      default:
        return scope;
    }
  };

  const tabs: ReadonlyArray<{
    readonly id: OpsTab;
    readonly label: string;
    readonly icon: typeof ShieldCheckIcon;
    readonly count?: number;
    readonly alertDot?: boolean;
  }> = [
    {
      id: "approvals",
      label: t("Approvals", "审批"),
      icon: ShieldCheckIcon,
      count: pendingApprovals.length,
      alertDot: pendingApprovals.length > 0,
    },
    {
      id: "audit",
      label: t("Audit", "审计日志"),
      icon: FileTextIcon,
      count: auditRecords.length,
    },
    {
      id: "memory",
      label: t("Memory", "记忆"),
      icon: BrainIcon,
      count: memories.length,
    },
    {
      id: "backup",
      label: t("Backup", "备份"),
      icon: DatabaseBackupIcon,
    },
    {
      id: "accounts",
      label: t("Accounts", "账号与额度"),
      icon: KeyRoundIcon,
    },
  ];

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-7xl flex-col gap-5">
      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
          {error}
        </div>
      ) : null}

      {/* Hairline Segmented Tab Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label={t("Operations sections", "运维与治理模块")}
          className="relative isolate inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5"
        >
          <SlidingTabIndicator variant="hairline" />
          {tabs.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(item.id)}
                className={`relative z-1 inline-flex h-6.5 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors ${
                  active
                    ? "bg-background font-medium text-foreground shadow-2xs ring-1 ring-border/70 in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none in-[[data-sliding-indicator-ready]]:ring-0"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Icon className="size-3.5 opacity-75" />
                <span>{item.label}</span>
                {item.alertDot ? (
                  <span className="size-1.5 rounded-full bg-[#E54826] dark:bg-[#FF5A36]" />
                ) : null}
                {item.count !== undefined ? (
                  <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    <AnimatedNumber value={item.count} />
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        <Button size="xs" variant="ghost" disabled={loading} onClick={() => void loadAll()}>
          <RefreshCwIcon className="size-3.5" />
          {t("Refresh", "刷新")}
        </Button>
      </div>

      {/* Accounts & Quota */}
      {tab === "accounts" ? <BotvisAccountsContent /> : null}

      {/* Approvals Queue */}
      {tab === "approvals" ? (
        <section className="workspace-card overflow-hidden bg-background text-xs">
          <div className="flex items-center justify-between border-b border-border bg-card px-4 py-2.5">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-foreground">
                {t("Approval Requests", "审批请求队列")}
              </span>
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {t(
                  `${pendingApprovals.length} pending / ${approvals.length} total`,
                  `${pendingApprovals.length} 待处理 / 共 ${approvals.length} 条`,
                )}
              </span>
            </div>
          </div>

          {approvals.length === 0 ? (
            <div className="px-4 py-14 text-center text-muted-foreground">
              {t("No approval requests recorded.", "暂无审批请求记录。")}
            </div>
          ) : (
            <div className="divide-y divide-border">
              {approvals.map((approval) => {
                const isPending = approval.status === "pending";
                return (
                  <div key={approval.id} className="relative space-y-2.5 py-3.5 pr-4 pl-5">
                    {/* Subtle Left Risk Accent Bar */}
                    <span
                      aria-hidden
                      className={`absolute inset-y-0 left-0 w-0.5 ${riskAccentBarClass(approval.riskLevel, isPending)}`}
                    />

                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13px] font-semibold text-foreground">
                            {approval.action}
                          </span>
                          <RiskLevelBadge level={approval.riskLevel} />
                          <ApprovalStatusBadge status={approval.status} />
                          {approval.untrustedSource ? (
                            <span className="inline-flex items-center gap-1 rounded border border-destructive/30 bg-destructive/8 px-1.5 py-0.5 font-mono text-[10.5px] text-destructive-foreground">
                              <AlertTriangleIcon className="size-3" />
                              {t("Untrusted source", "非可信输入源")}
                            </span>
                          ) : null}
                        </div>

                        <p className="text-xs leading-relaxed text-muted-foreground">
                          {approval.summary}
                        </p>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-muted-foreground">
                          <span>
                            {t("actor", "执行者")}: {approval.actor}
                          </span>
                          <span>·</span>
                          <span>
                            {t("task", "任务")}:{" "}
                            <button
                              type="button"
                              className="cursor-pointer underline decoration-border underline-offset-2 hover:text-foreground"
                              onClick={() => openBotvisTaskDrawer(approval.taskId)}
                            >
                              {approval.taskId}
                            </button>
                          </span>
                          {approval.provider ? (
                            <>
                              <span>·</span>
                              <span>
                                {approval.provider}
                                {approval.model ? ` / ${approval.model}` : ""}
                              </span>
                            </>
                          ) : null}
                          <span>·</span>
                          <span className="tabular-nums">
                            {formatShortTimestamp(approval.createdAt)}
                          </span>
                        </div>
                      </div>
                    </div>

                    {Object.keys(approval.requestPayload ?? {}).length > 0 ? (
                      <pre className="max-h-32 overflow-auto rounded-md border border-border bg-card px-3 py-2 font-mono text-[11px] text-muted-foreground">
                        {JSON.stringify(approval.requestPayload, null, 2)}
                      </pre>
                    ) : null}

                    {isPending ? (
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <div className="min-w-56 flex-1">
                          <Input
                            size="compact"
                            value={approvalNotes[approval.id] ?? ""}
                            onChange={(e) =>
                              setApprovalNotes((prev) => ({
                                ...prev,
                                [approval.id]: e.target.value,
                              }))
                            }
                            placeholder={t(
                              "Optional note for audit trail...",
                              "可选审批备注（记入审计日志）...",
                            )}
                          />
                        </div>
                        <Button
                          size="xs"
                          disabled={busyKey !== null}
                          onClick={() => void handleDecideApproval(approval.id, "approved")}
                        >
                          <CheckIcon className="size-3.5" />
                          {t("Approve", "批准")}
                        </Button>
                        <Button
                          size="xs"
                          variant="destructive-outline"
                          disabled={busyKey !== null}
                          onClick={() => void handleDecideApproval(approval.id, "rejected")}
                        >
                          <XIcon className="size-3.5" />
                          {t("Reject", "拒绝")}
                        </Button>
                      </div>
                    ) : (
                      <div className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        {t("Decided by", "处理人")} {approval.decidedBy ?? t("user", "用户")}{" "}
                        {t("at", "于")} {formatShortTimestamp(approval.decidedAt)}
                        {approval.decisionNote
                          ? ` · ${t("Note", "备注")}: ${approval.decisionNote}`
                          : ""}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : null}

      {/* Immutable Audit Log Table */}
      {tab === "audit" ? (
        <section className="workspace-card overflow-hidden bg-background text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-4 py-2.5">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-foreground">
                {t("Immutable Audit Log", "不可变审计日志")}
              </span>
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {filteredAudit.length}
              </span>
            </div>
            <div className="w-64">
              <Input
                size="compact"
                type="search"
                value={auditQuery}
                onChange={(e) => setAuditQuery(e.target.value)}
                placeholder={t("Filter actor, action, project...", "筛选执行者、动作、项目...")}
              />
            </div>
          </div>

          {filteredAudit.length === 0 ? (
            <div className="px-4 py-12 text-center text-muted-foreground">
              {t("No audit records found.", "暂无符合条件的审计日志。")}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-card/50 text-[11px] text-muted-foreground">
                    <th className="py-2 pr-3 pl-4 font-medium">{t("Time", "时间")}</th>
                    <th className="py-2 pr-3 font-medium">{t("Actor", "执行者")}</th>
                    <th className="py-2 pr-3 font-medium">{t("Action", "动作")}</th>
                    <th className="py-2 pr-3 font-medium">
                      {t("Provider / Model", "服务商 / 模型")}
                    </th>
                    <th className="py-2 pr-3 font-medium">{t("Task", "任务")}</th>
                    <th className="py-2 pr-4 font-medium">{t("Result", "结果")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredAudit.map((rec) => (
                    <tr key={rec.id} className="transition-colors hover:bg-muted/25">
                      <td className="whitespace-nowrap py-2 pr-3 pl-4 font-mono text-[11px] tabular-nums text-muted-foreground">
                        {formatShortTimestamp(rec.createdAt)}
                      </td>
                      <td className="whitespace-nowrap py-2 pr-3 font-medium text-foreground">
                        {rec.actor}
                      </td>
                      <td className="py-2 pr-3 font-mono text-[11px] text-foreground">
                        {rec.action}
                      </td>
                      <td className="py-2 pr-3 font-mono text-[11px] text-muted-foreground">
                        {rec.provider ?? "-"}
                        {rec.model ? ` / ${rec.model}` : ""}
                      </td>
                      <td className="whitespace-nowrap py-2 pr-3 font-mono text-[11px]">
                        {rec.taskId ? (
                          <button
                            type="button"
                            className="cursor-pointer underline decoration-border underline-offset-2 hover:text-foreground"
                            onClick={() => openBotvisTaskDrawer(rec.taskId!)}
                          >
                            {rec.taskId}
                          </button>
                        ) : (
                          <span className="text-muted-foreground">-</span>
                        )}
                      </td>
                      <td className="py-2 pr-4 font-mono text-[11px]">
                        {rec.error ? (
                          <span className="text-destructive-foreground">{rec.error}</span>
                        ) : (
                          <span className="text-muted-foreground">{rec.result ?? "ok"}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {/* Bot Memory Scoped Viewer */}
      {tab === "memory" ? (
        <section className="space-y-3.5 text-xs">
          <form
            onSubmit={(e) => void handleSaveMemory(e)}
            className="overflow-hidden workspace-card"
          >
            <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
              <span className="font-semibold text-foreground">
                {t("Record Memory Entry", "新增记忆条目")}
              </span>
              <span className="font-mono text-[11px] text-muted-foreground">
                {t("Scoped persistence", "按作用域持久化")}
              </span>
            </div>

            <div className="grid gap-3 bg-background p-4 sm:grid-cols-3">
              <label className="space-y-1">
                <span className="text-[11px] font-medium text-foreground">
                  {t("Bot ID", "Bot 标识")}
                </span>
                <Input
                  size="compact"
                  value={memoryBotId}
                  onChange={(e) => setMemoryBotId(e.target.value)}
                  placeholder="supervisor"
                />
              </label>

              <div className="space-y-1">
                <span className="block text-[11px] font-medium text-foreground">
                  {t("Scope", "作用域")}
                </span>
                <Select
                  value={memoryScope}
                  onValueChange={(value) => {
                    if (value) setMemoryScope(value as BotMemoryScope);
                  }}
                >
                  <SelectTrigger size="compact" aria-label={t("Scope", "作用域")}>
                    <SelectValue>{formatMemoryScope(memoryScope)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start" alignItemWithTrigger={false}>
                    {MEMORY_SCOPES.map((scope) => (
                      <SelectItem hideIndicator key={scope} value={scope}>
                        {formatMemoryScope(scope)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              <label className="space-y-1">
                <span className="text-[11px] font-medium text-foreground">
                  {t("Reference Key (contentRef)", "引用键 (contentRef)")}
                </span>
                <Input
                  size="compact"
                  font="mono"
                  value={memoryContentRef}
                  onChange={(e) => setMemoryContentRef(e.target.value)}
                  placeholder="policy:deploy-window"
                />
              </label>

              <label className="space-y-1 sm:col-span-3">
                <span className="text-[11px] font-medium text-foreground">
                  {t("Memory Content", "记忆内容")}
                </span>
                <Textarea
                  size="sm"
                  rows={2}
                  value={memoryContent}
                  onChange={(e) => setMemoryContent(e.target.value)}
                  placeholder={t(
                    "Always run unit tests before creating a release tag.",
                    "发布打标前务必先完成全部单元测试。",
                  )}
                />
              </label>

              <div className="space-y-3 sm:col-span-3">
                <MemoryOrganizationFields draft={organization} />
                <MemoryRecallField
                  value={memoryRecallMode}
                  onChange={setMemoryRecallMode}
                  userLocked={memoryLocked}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 sm:col-span-3">
                <div className="flex items-center gap-2 text-muted-foreground">
                  <Switch
                    size="sm"
                    checked={memoryLocked}
                    onCheckedChange={setMemoryLocked}
                    aria-label={t("User-locked", "用户锁定")}
                  />
                  <span>
                    {t(
                      "User-locked (protected from automated overwrites)",
                      "用户锁定（防止自动运行覆盖）",
                    )}
                  </span>
                </div>
                <Button
                  type="submit"
                  size="xs"
                  disabled={busyKey === "save-memory" || organization.invalid}
                >
                  {busyKey === "save-memory"
                    ? t("Saving...", "保存中...")
                    : t("Save Memory Entry", "保存记忆条目")}
                </Button>
              </div>
            </div>
          </form>

          <div className="workspace-card overflow-hidden bg-background">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-4 py-2.5">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-foreground">
                  {t("Scoped Bot Memory", "分层 Bot 记忆")}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {topicFilter.memories.length}
                </span>
              </div>
              {topicFilter.filter}
              <div className="w-36">
                <Select
                  value={memoryScopeFilter || ALL_SCOPES_SENTINEL}
                  onValueChange={(value) => {
                    setMemoryScopeFilter(
                      !value || value === ALL_SCOPES_SENTINEL ? "" : (value as BotMemoryScope),
                    );
                  }}
                >
                  <SelectTrigger
                    size="compact"
                    aria-label={t("Filter memory scope", "按作用域筛选")}
                  >
                    <SelectValue>
                      {memoryScopeFilter
                        ? formatMemoryScope(memoryScopeFilter)
                        : t("All scopes", "全部作用域")}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    <SelectItem hideIndicator value={ALL_SCOPES_SENTINEL}>
                      {t("All scopes", "全部作用域")}
                    </SelectItem>
                    {MEMORY_SCOPES.map((scope) => (
                      <SelectItem hideIndicator key={scope} value={scope}>
                        {formatMemoryScope(scope)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </div>

            {topicFilter.memories.length === 0 ? (
              <div className="px-4 py-12 text-center text-muted-foreground">
                {t("No scoped bot memory entries recorded yet.", "暂无分层 Bot 记忆记录。")}
              </div>
            ) : (
              <div className="divide-y divide-border">
                {topicFilter.memories.map((entry) => (
                  <div key={entry.id} className="space-y-1.5 px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded border border-border bg-card px-1.5 py-px font-mono text-[10.5px] text-foreground">
                          {formatMemoryScope(entry.scope)}
                        </span>
                        <MemoryRecallBadge entry={entry} />
                        <span className="font-mono text-[11px] font-medium text-foreground">
                          {entry.botId} · {entry.contentRef}
                        </span>
                        {entry.userLocked ? (
                          <span className="inline-flex items-center gap-1 rounded border border-warning/35 bg-warning/8 px-1.5 py-px font-mono text-[10.5px] text-warning-foreground">
                            <LockIcon className="size-2.5" />
                            {t("Locked", "已锁定")}
                          </span>
                        ) : null}
                      </div>
                      <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
                        {entry.sourceRef} · {formatShortTimestamp(entry.updatedAt)}
                      </span>
                    </div>
                    <MemoryTopicLabels entry={entry} />
                    {entry.content ? (
                      <p className="text-xs leading-relaxed text-foreground/90">{entry.content}</p>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      ) : null}

      {/* Rebuild Projections & Backup Export / Restore */}
      {tab === "backup" ? (
        <section className="grid divide-y divide-border workspace-card overflow-hidden bg-background text-xs lg:grid-cols-2 lg:divide-x lg:divide-y-0">
          <div className="flex flex-col">
            <div className="border-b border-border bg-card px-4 py-2.5">
              <h3 className="font-semibold text-foreground">
                {t("Data Repair & Backup Export", "数据修复与备份导出")}
              </h3>
            </div>
            <div className="space-y-3 p-4">
              <p className="leading-relaxed text-muted-foreground">
                {t(
                  "If lists look out of sync, rebuild your local index from history, or export a backup (without secret values) as a ",
                  "当列表显示异常时，可从历史记录重新整理本地数据索引，或导出不含真实密钥的 ",
                )}
                <code className="font-mono text-foreground">botvis-backup-v1</code>
                {t(" bundle.", " 备份文件。")}
              </p>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busyKey !== null}
                  onClick={() => void handleRebuildProjections()}
                >
                  <RefreshCwIcon className="size-3.5" />
                  {busyKey === "rebuild"
                    ? t("Rebuilding...", "整理中...")
                    : t("Rebuild Data Index", "重新整理索引")}
                </Button>
                <Button
                  size="xs"
                  disabled={busyKey !== null}
                  onClick={() => void handleExportBackup()}
                >
                  <DownloadIcon className="size-3.5" />
                  {busyKey === "export"
                    ? t("Exporting...", "导出中...")
                    : t("Export Backup (v1)", "导出备份 (v1)")}
                </Button>
              </div>

              {rebuildResult ? (
                <div className="rounded-md border border-success/30 bg-success/8 px-3 py-2.5">
                  <div className="font-medium text-foreground">
                    {t("Data Index Rebuilt", "索引整理完成")}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                    {t(
                      `Replayed ${rebuildResult.replayedEvents} append-only events.`,
                      `已重放 ${rebuildResult.replayedEvents} 条事件日志。`,
                    )}{" "}
                    {rebuildResult.message ?? ""}
                  </div>
                </div>
              ) : null}

              {exportedBundle ? (
                <div className="space-y-1 rounded-md border border-border bg-card px-3 py-2.5">
                  <div className="font-mono text-[11px] font-medium tabular-nums text-foreground">
                    {t("Exported", "已导出")} {exportedBundle.format} ·{" "}
                    {formatShortTimestamp(exportedBundle.exportedAt)}
                  </div>
                  <div className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    {exportedBundle.projects.length} {t("projects", "项目")} ·{" "}
                    {exportedBundle.tasks.length} {t("tasks", "任务")} ·{" "}
                    {exportedBundle.schedules.length} {t("schedules", "定时任务")} ·{" "}
                    {exportedBundle.events.length} {t("events", "事件")} ·{" "}
                    {exportedBundle.excludedSecrets.length} {t("secrets excluded", "密钥已排除")}
                  </div>
                </div>
              ) : null}
            </div>
          </div>

          <div className="flex flex-col">
            <div className="border-b border-border bg-card px-4 py-2.5">
              <h3 className="font-semibold text-foreground">
                {t("Restore Backup (botvis-backup-v1)", "恢复备份 (botvis-backup-v1)")}
              </h3>
            </div>
            <div className="space-y-3 p-4">
              <p className="leading-relaxed text-muted-foreground">
                {t("Paste a ", "粘贴 ")}
                <code className="font-mono text-foreground">botvis-backup-v1</code>
                {t(
                  " JSON bundle to restore state. Missing project paths remain preserved and high-risk runs stay suspended pending review.",
                  " JSON 备份内容以恢复状态。缺失的项目路径会被安全保留，高风险运行将暂停等待确认。",
                )}
              </p>

              <Textarea
                size="sm"
                rows={5}
                value={restoreJson}
                onChange={(e) => setRestoreJson(e.target.value)}
                placeholder='{"format": "botvis-backup-v1", "schemaVersion": 1, ...}'
              />

              <div className="flex justify-end">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busyKey !== null || !restoreJson.trim()}
                  onClick={() => void handleRestoreBackup()}
                >
                  <UploadIcon className="size-3.5" />
                  {busyKey === "restore"
                    ? t("Restoring...", "恢复中...")
                    : t("Restore Backup", "恢复备份")}
                </Button>
              </div>

              {restoreReport ? (
                <div className="space-y-1.5 rounded-md border border-success/30 bg-success/8 px-3 py-2.5">
                  <div className="font-mono text-[11px] font-medium tabular-nums text-foreground">
                    {t("Restore Complete", "恢复完成")} ·{" "}
                    {formatShortTimestamp(restoreReport.restoredAt)}
                  </div>
                  <div className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    {t("Projects", "项目")}: {restoreReport.restoredProjects} ({t("valid", "有效")}:{" "}
                    {restoreReport.validProjects.length}, {t("missing", "缺失")}:{" "}
                    {restoreReport.missingProjects.length}) · {t("Tasks", "任务")}:{" "}
                    {restoreReport.restoredTasks} · {t("Schedules", "定时任务")}:{" "}
                    {restoreReport.restoredSchedules} · {t("Events", "事件")}:{" "}
                    {restoreReport.restoredEvents}
                  </div>
                  {restoreReport.suspendedHighRiskRuns.length > 0 ? (
                    <div className="font-mono text-[11px] text-warning-foreground">
                      {t("Suspended high-risk runs", "已挂起高风险运行")}:{" "}
                      {restoreReport.suspendedHighRiskRuns.join(", ")}
                    </div>
                  ) : null}
                  {restoreReport.warnings.length > 0 ? (
                    <ul className="list-disc pl-4 text-muted-foreground">
                      {restoreReport.warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}

      {tab === "approvals" || tab === "backup" || tab === "accounts" ? (
        <AppTelemetryPrivacyCard />
      ) : null}
    </div>
  );
}

export default function BotvisApprovalsView() {
  const t = useBotvisText();
  return (
    <BotvisShell section="approvals" title={t("Approvals & Ops", "审批与运维")}>
      <BotvisApprovalsAndOpsContent defaultTab="approvals" />
    </BotvisShell>
  );
}

export function BotvisSettingsPage() {
  return (
    <div
      className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto p-4 pb-8 sm:p-6 sm:pb-10"
      data-settings-page-scroll
    >
      <div className="mx-auto max-w-7xl">
        <BotvisLanguageSettingCard />
      </div>
      <BotvisApprovalsAndOpsContent defaultTab="accounts" />
    </div>
  );
}
