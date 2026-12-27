import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  InfoIcon,
  SparklesIcon,
  Trash2Icon,
  WrenchIcon,
} from "lucide-react";
import type {
  McpConfigRepairIssue,
  McpConnectorsOrganizePlan,
  McpDuplicateEntry,
  McpDuplicateGroup,
  McpOrganizeOperation,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";

import { useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";

export interface McpOrganizeDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onApplied: (message: string) => void;
}

type CleanupMode = "disable" | "delete";

export function McpOrganizeDialog({ open, onOpenChange, onApplied }: McpOrganizeDialogProps) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const locale = useBotvisLocale();

  const [plan, setPlan] = useState<McpConnectorsOrganizePlan | null>(null);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cleanupMode, setCleanupMode] = useState<CleanupMode>("disable");
  const [selectedEntries, setSelectedEntries] = useState<Set<string>>(new Set());
  const [selectedRepairs, setSelectedRepairs] = useState<Set<string>>(new Set());
  const [canonicalByGroup, setCanonicalByGroup] = useState<Record<string, string>>({});
  const [enabledDriftGroups, setEnabledDriftGroups] = useState<Set<string>>(new Set());
  const [sharedExpanded, setSharedExpanded] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads latest MCP duplicate/drift/repair organize plan from server when the dialog opens
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void api
      .getMcpConnectorsOrganizePlan()
      .then((next) => {
        if (cancelled) return;
        setError(null);
        setPlan(next);
        // Pre-select non-recommended duplicate entries in actionable groups (safe disable by default)
        const defaults = new Set<string>();
        const repairDefaults = new Set<string>();
        const canonicals: Record<string, string> = {};
        for (const issue of next.repairIssues ?? []) {
          if (issue.autoFixable) {
            repairDefaults.add(issue.id);
          }
        }
        for (const group of next.groups) {
          if (group.severity === "actionable") {
            const keepEntry = group.entries.find((e) => e.recommendedKeep) ?? group.entries[0];
            for (const entry of group.entries) {
              if (entry.entryKey !== keepEntry?.entryKey) {
                defaults.add(entry.entryKey);
              }
            }
          } else if (group.severity === "warning") {
            const keepEntry = group.entries.find((e) => e.recommendedKeep) ?? group.entries[0];
            if (keepEntry) canonicals[group.id] = keepEntry.entryKey;
          }
        }
        setSelectedEntries(defaults);
        setSelectedRepairs(repairDefaults);
        setCanonicalByGroup(canonicals);
        setEnabledDriftGroups(new Set());
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [api, open]);

  const loading = open && plan === null && error === null;

  const repairIssues = useMemo(() => plan?.repairIssues ?? [], [plan]);
  const actionableGroups = useMemo(
    () => (plan?.groups ?? []).filter((g) => g.severity === "actionable"),
    [plan],
  );
  const driftGroups = useMemo(
    () => (plan?.groups ?? []).filter((g) => g.severity === "warning"),
    [plan],
  );
  const sharedGroups = useMemo(
    () => (plan?.groups ?? []).filter((g) => g.severity === "info"),
    [plan],
  );

  const toggleRepair = (issueId: string) => {
    setSelectedRepairs((prev) => {
      const next = new Set(prev);
      if (next.has(issueId)) next.delete(issueId);
      else next.add(issueId);
      return next;
    });
  };

  const toggleEntry = (entryKey: string) => {
    setSelectedEntries((prev) => {
      const next = new Set(prev);
      if (next.has(entryKey)) next.delete(entryKey);
      else next.add(entryKey);
      return next;
    });
  };

  const toggleDriftGroup = (groupId: string) => {
    setEnabledDriftGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  };

  const plannedOperations = useMemo<McpOrganizeOperation[]>(() => {
    if (!plan) return [];
    const ops: McpOrganizeOperation[] = [];
    const seenTargets = new Set<string>();

    for (const issue of plan.repairIssues ?? []) {
      if (!selectedRepairs.has(issue.id)) continue;
      if (issue.autoFixable && issue.suggestedCommand) {
        const envUpdates: Record<string, string> = {};
        for (const patch of issue.envPatches ?? []) {
          envUpdates[patch.key] = patch.suggestedValue;
        }
        ops.push({
          op: "repair_path",
          serverName: issue.serverName,
          client: issue.client,
          configPath: issue.configPath,
          projectPath: issue.projectPath,
          newCommand: issue.suggestedCommand,
          ...(issue.suggestedCwd ? { newCwd: issue.suggestedCwd } : {}),
          ...(Object.keys(envUpdates).length > 0 ? { envUpdates } : {}),
        });
      } else {
        ops.push({
          op: cleanupMode,
          serverName: issue.serverName,
          client: issue.client,
          configPath: issue.configPath,
          projectPath: issue.projectPath,
        });
      }
    }

    for (const group of plan.groups) {
      if (group.severity === "warning" && enabledDriftGroups.has(group.id)) {
        const canonicalKey = canonicalByGroup[group.id];
        const canonical = group.entries.find((e) => e.entryKey === canonicalKey);
        if (canonical) {
          for (const target of group.entries) {
            if (target.entryKey === canonical.entryKey) continue;
            if (
              (target.endpointOrCommand ?? "").trim() === (canonical.endpointOrCommand ?? "").trim()
            ) {
              continue;
            }
            ops.push({
              op: "unify_endpoint",
              serverName: target.serverName,
              sourceClient: canonical.client,
              sourceConfigPath: canonical.configPath,
              sourceProjectPath: canonical.projectPath,
              targetClient: target.client,
              targetConfigPath: target.configPath,
              targetProjectPath: target.projectPath,
            });
          }
        }
        continue;
      }

      for (const entry of group.entries) {
        if (!selectedEntries.has(entry.entryKey)) continue;
        if (seenTargets.has(entry.entryKey)) continue;
        seenTargets.add(entry.entryKey);
        if (cleanupMode === "disable" && !entry.enabled) continue;
        ops.push({
          op: cleanupMode,
          serverName: entry.serverName,
          client: entry.client,
          configPath: entry.configPath,
          projectPath: entry.projectPath,
        });
      }
    }
    return ops;
  }, [plan, selectedRepairs, selectedEntries, cleanupMode, enabledDriftGroups, canonicalByGroup]);

  const handleApply = async () => {
    if (plannedOperations.length === 0) return;
    setApplying(true);
    setError(null);
    try {
      const res = await api.applyMcpConnectorsOrganize(plannedOperations);
      if (!res.ok && res.errors.length > 0) {
        setError(res.errors.map((e) => `${e.target}: ${e.message}`).join("; "));
        if (res.appliedCount === 0) return;
      }
      onOpenChange(false);
      onApplied(
        res.backupFiles.length > 0
          ? t(
              `Applied ${res.appliedCount} cleanup action(s). Backup saved for ${res.backupFiles.length} config file(s).`,
              `已完成 ${res.appliedCount} 项整理操作，并已自动备份 ${res.backupFiles.length} 个配置文件（0600 权限）。`,
            )
          : t(
              `Applied ${res.appliedCount} cleanup action(s).`,
              `已完成 ${res.appliedCount} 项整理操作。`,
            ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setApplying(false);
    }
  };

  const renderSelectableEntry = (entry: McpDuplicateEntry, group: McpDuplicateGroup) => {
    const checked = selectedEntries.has(entry.entryKey);
    const keepHint = entry.recommendedKeep && group.severity === "actionable";
    return (
      <label
        key={entry.entryKey}
        data-mcp-organize-entry={`${entry.client}:${entry.serverName}`}
        className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-xs transition-colors ${
          checked
            ? "border-amber-500/45 bg-amber-500/8"
            : "border-border/70 bg-background hover:bg-muted/40"
        }`}
      >
        <input
          type="checkbox"
          className="mt-0.5 size-3.5 shrink-0 accent-primary"
          checked={checked}
          onChange={() => toggleEntry(entry.entryKey)}
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <code className="font-mono font-medium text-foreground">{entry.serverName}</code>
            <Badge variant="outline" size="sm">
              {entry.clientLabel}
            </Badge>
            {entry.scope === "project" ? (
              <Badge variant="secondary" size="sm">
                {t("Project", "项目级")}
              </Badge>
            ) : null}
            {keepHint ? (
              <Badge variant="success" size="sm">
                {t("Recommended keep", "建议保留")}
              </Badge>
            ) : null}
            {!entry.enabled ? (
              <Badge variant="secondary" size="sm">
                {entry.stashed
                  ? t("Disabled (stashed)", "已禁用（已暂存）")
                  : t("Disabled", "已禁用")}
              </Badge>
            ) : null}
          </div>
          {entry.endpointOrCommand ? (
            <code className="block truncate font-mono text-[11px] text-muted-foreground">
              {entry.endpointOrCommand}
            </code>
          ) : null}
          <div className="truncate font-mono text-[10px] text-muted-foreground/80">
            {entry.configPath}
          </div>
        </div>
      </label>
    );
  };

  const renderRepairIssue = (issue: McpConfigRepairIssue) => {
    const checked = selectedRepairs.has(issue.id);
    const envCount = issue.envPatches?.length ?? 0;
    return (
      <label
        key={issue.id}
        data-mcp-repair-issue={`${issue.client}:${issue.serverName}`}
        className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-xs transition-colors ${
          checked
            ? issue.autoFixable
              ? "border-emerald-500/45 bg-emerald-500/8"
              : "border-amber-500/45 bg-amber-500/8"
            : "border-border/70 bg-background hover:bg-muted/40"
        }`}
      >
        <input
          type="checkbox"
          className="mt-0.5 size-3.5 shrink-0 accent-primary"
          checked={checked}
          onChange={() => toggleRepair(issue.id)}
        />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <code className="font-mono font-medium text-foreground">{issue.serverName}</code>
            <Badge variant="outline" size="sm">
              {issue.clientLabel}
            </Badge>
            {issue.autoFixable ? (
              <Badge variant="success" size="sm">
                {t("Auto-repairable", "可自动修复")}
              </Badge>
            ) : (
              <Badge variant="warning" size="sm">
                {t("Missing binary", "文件缺失")}
              </Badge>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground">
            {locale === "zh" ? issue.summaryZh : issue.summaryEn}
          </p>
          <div className="space-y-0.5 font-mono text-[10px]">
            <div className="truncate text-destructive/90 line-through">{issue.currentCommand}</div>
            {issue.suggestedCommand ? (
              <div className="truncate text-emerald-700 dark:text-emerald-400">
                → {issue.suggestedCommand}
                {envCount > 0
                  ? t(` (+${envCount} env path(s))`, `（同步更新 ${envCount} 项环境变量路径）`)
                  : ""}
              </div>
            ) : null}
          </div>
          <div className="truncate font-mono text-[10px] text-muted-foreground/80">
            {issue.configPath}
          </div>
        </div>
      </label>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup
        className="flex max-h-[85vh] max-w-2xl flex-col overflow-hidden"
        data-testid="mcp-organize-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <SparklesIcon className="size-4 text-primary" />
            <span>{t("Organize & Repair MCPs", "一键整理与修复 MCP")}</span>
          </DialogTitle>
          <DialogDescription>
            {t(
              "Inspect broken startup paths, duplicate entries, alias conflicts, and cross-client endpoint drift. Every modified config file is backed up locally (0600) before saving.",
              "自动检测失效的启动路径（os error 2）、同一配置内的重复别名、相同入口、旧路径副本以及跨客户端配置不一致；每次修改前都会自动在 Botvis 本地保存 0600 权限备份。",
            )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="min-h-0 flex-1 space-y-4 overflow-y-auto">
          {error ? (
            <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          ) : null}

          {loading ? (
            <div className="py-12 text-center text-xs text-muted-foreground">
              {t(
                "Scanning local MCP configs for broken paths and duplicates...",
                "正在扫描本机 MCP 配置失效路径与重复项...",
              )}
            </div>
          ) : !plan ||
            (repairIssues.length === 0 &&
              actionableGroups.length === 0 &&
              driftGroups.length === 0 &&
              sharedGroups.length === 0) ? (
            <div className="flex flex-col items-center gap-2 py-12 text-center">
              <CheckCircle2Icon className="size-8 text-emerald-500" />
              <div className="text-sm font-medium text-foreground">
                {t("Everything looks clean", "未发现失效路径、重复或冲突的 MCP 配置")}
              </div>
              <p className="max-w-sm text-xs text-muted-foreground">
                {t(
                  "No broken executable paths, duplicate aliases, legacy paths, or endpoint drift were detected across your local MCP files.",
                  "本机所有客户端配置文件中未检测到启动路径失效、重复别名、旧路径或地址不一致问题。",
                )}
              </p>
            </div>
          ) : (
            <>
              {/* 0. Broken executable path diagnostics & auto-repair */}
              {repairIssues.length > 0 ? (
                <div className="space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <WrenchIcon className="size-3.5 text-emerald-500" />
                    <span>
                      {t(
                        `Broken startup paths & missing binaries (${repairIssues.length})`,
                        `启动错误与失效路径修复 (${repairIssues.length})`,
                      )}
                    </span>
                  </div>
                  <div className="space-y-2 rounded-xl border border-emerald-500/30 bg-emerald-500/4 p-3">
                    <div className="space-y-1.5">{repairIssues.map(renderRepairIssue)}</div>
                  </div>
                </div>
              ) : null}

              {/* Action mode switcher */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/75 bg-muted/30 px-3 py-2 text-xs">
                <span className="font-medium text-foreground">
                  {t("Action for checked duplicates:", "对勾选的重复项执行：")}
                </span>
                <div className="inline-flex items-center gap-1 rounded-md border border-border bg-background p-0.5">
                  <button
                    type="button"
                    data-mcp-organize-mode="disable"
                    onClick={() => setCleanupMode("disable")}
                    className={`cursor-pointer rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      cleanupMode === "disable"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {t("Disable (reversible)", "临时禁用（可恢复）")}
                  </button>
                  <button
                    type="button"
                    data-mcp-organize-mode="delete"
                    onClick={() => setCleanupMode("delete")}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      cleanupMode === "delete"
                        ? "bg-destructive text-destructive-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <Trash2Icon className="size-3" />
                    <span>{t("Delete permanently", "彻底删除")}</span>
                  </button>
                </div>
              </div>

              {/* 1. Actionable duplicates */}
              {actionableGroups.length > 0 ? (
                <div className="space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <AlertTriangleIcon className="size-3.5 text-amber-500" />
                    <span>
                      {t(
                        `Safe to clean up (${actionableGroups.length})`,
                        `可安全清理的重复项 (${actionableGroups.length})`,
                      )}
                    </span>
                  </div>
                  {actionableGroups.map((group) => (
                    <div
                      key={group.id}
                      data-mcp-organize-group={group.kind}
                      className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/4 p-3"
                    >
                      <div className="space-y-0.5">
                        <div className="text-xs font-medium text-foreground">
                          {locale === "zh" ? group.titleZh : group.titleEn}
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          {locale === "zh" ? group.summaryZh : group.summaryEn}
                        </p>
                      </div>
                      <div className="space-y-1.5">
                        {group.entries.map((entry) => renderSelectableEntry(entry, group))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}

              {/* 2. Cross-client config drift */}
              {driftGroups.length > 0 ? (
                <div className="space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <AlertTriangleIcon className="size-3.5 text-orange-500" />
                    <span>
                      {t(
                        `Endpoint drift across clients (${driftGroups.length})`,
                        `跨客户端配置不一致 (${driftGroups.length})`,
                      )}
                    </span>
                  </div>
                  {driftGroups.map((group) => {
                    const active = enabledDriftGroups.has(group.id);
                    const canonicalKey = canonicalByGroup[group.id];
                    return (
                      <div
                        key={group.id}
                        data-mcp-organize-group="config_drift"
                        className="space-y-2 rounded-xl border border-border/80 bg-card p-3"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="space-y-0.5">
                            <div className="text-xs font-medium text-foreground">
                              {locale === "zh" ? group.titleZh : group.titleEn}
                            </div>
                            <p className="text-[11px] text-muted-foreground">
                              {locale === "zh" ? group.summaryZh : group.summaryEn}
                            </p>
                          </div>
                          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-foreground">
                            <input
                              type="checkbox"
                              className="size-3.5 accent-primary"
                              checked={active}
                              onChange={() => toggleDriftGroup(group.id)}
                            />
                            <span>{t("Unify to selected", "统一至所选地址")}</span>
                          </label>
                        </div>
                        <div className="space-y-1.5">
                          {group.entries.map((entry) => (
                            <label
                              key={entry.entryKey}
                              className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-xs transition-colors ${
                                canonicalKey === entry.entryKey
                                  ? "border-primary/50 bg-primary/6"
                                  : "border-border/70 bg-background hover:bg-muted/40"
                              }`}
                            >
                              <input
                                type="radio"
                                name={`canonical-${group.id}`}
                                className="mt-0.5 size-3.5 shrink-0 accent-primary"
                                checked={canonicalKey === entry.entryKey}
                                onChange={() => {
                                  setCanonicalByGroup((prev) => ({
                                    ...prev,
                                    [group.id]: entry.entryKey,
                                  }));
                                  setEnabledDriftGroups((prev) => new Set(prev).add(group.id));
                                }}
                              />
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Badge variant="outline" size="sm">
                                    {entry.clientLabel}
                                  </Badge>
                                  {entry.recommendedKeep ? (
                                    <Badge variant="info" size="sm">
                                      {t("Most used", "使用最多")}
                                    </Badge>
                                  ) : null}
                                </div>
                                <code className="block truncate font-mono text-[11px] text-foreground">
                                  {entry.endpointOrCommand ?? "-"}
                                </code>
                                <div className="truncate font-mono text-[10px] text-muted-foreground/80">
                                  {entry.configPath}
                                </div>
                              </div>
                            </label>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {/* 3. Shared across clients (collapsible, informational) */}
              {sharedGroups.length > 0 ? (
                <div className="rounded-xl border border-border/75 bg-muted/20">
                  <button
                    type="button"
                    onClick={() => setSharedExpanded((prev) => !prev)}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2.5 text-left text-xs font-medium text-foreground"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <InfoIcon className="size-3.5 text-muted-foreground" />
                      <span>
                        {t(
                          `Shared identically across multiple clients (${sharedGroups.length})`,
                          `跨客户端共有的相同配置 (${sharedGroups.length})`,
                        )}
                      </span>
                    </span>
                    {sharedExpanded ? (
                      <ChevronDownIcon className="size-3.5 text-muted-foreground" />
                    ) : (
                      <ChevronRightIcon className="size-3.5 text-muted-foreground" />
                    )}
                  </button>
                  {sharedExpanded ? (
                    <div className="space-y-2 border-t border-border/60 p-3">
                      <p className="text-[11px] text-muted-foreground">
                        {t(
                          "Having the same MCP in Claude Code, Codex, and Antigravity is normal if you use all of them. Check only copies you want to disable or remove.",
                          "如果你同时使用 Claude Code、Codex、Antigravity 等多个客户端，相同配置属于正常现象；仅勾选你想禁用或删除的多余副本。",
                        )}
                      </p>
                      {sharedGroups.map((group) => (
                        <div
                          key={group.id}
                          className="space-y-1.5 rounded-lg border border-border/65 bg-background/80 p-2.5"
                        >
                          <div className="text-xs font-medium text-foreground">
                            {locale === "zh" ? group.titleZh : group.titleEn}
                          </div>
                          <div className="space-y-1">
                            {group.entries.map((entry) => renderSelectableEntry(entry, group))}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </DialogPanel>

        <DialogFooter className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] text-muted-foreground">
            {plannedOperations.length > 0
              ? t(
                  `${plannedOperations.length} action(s) selected · auto-backed up locally`,
                  `已选择 ${plannedOperations.length} 项操作 · 修改前自动本地备份`,
                )
              : t("No actions selected", "未选择任何操作")}
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
              {t("Cancel", "取消")}
            </Button>
            <Button
              size="sm"
              variant={
                cleanupMode === "delete" && plannedOperations.length > 0 ? "destructive" : "default"
              }
              disabled={applying || plannedOperations.length === 0}
              data-mcp-organize-apply=""
              onClick={() => void handleApply()}
            >
              {applying
                ? t("Applying...", "整理中...")
                : t(
                    `Apply (${plannedOperations.length})`,
                    `确认整理 (${plannedOperations.length})`,
                  )}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
