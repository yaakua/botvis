import { useState } from "react";
import {
  AlertTriangleIcon,
  ArrowUpCircleIcon,
  CheckCircle2Icon,
  CloudUploadIcon,
  DownloadIcon,
  ExternalLinkIcon,
  LockIcon,
  PlayIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
  Trash2Icon,
  UnlinkIcon,
  XIcon,
} from "lucide-react";
import type {
  BotPackLockRecord,
  BotPackManifestV2,
  BotPackMergeConflictResolution,
  BotPackMergeResolutionChoice,
  BotPackSanitizePreviewResult,
  BotPackSmokeTestResult,
  BotPackUninstallPlan,
  BotPackUpdatePlan,
  BotvisAccountState,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";

import type { BotRosterItem } from "../api.ts";
import { openBotvisWelcomeOnboarding, useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { isBotStoreAuthRequiredError } from "./botStoreInstall.logic.ts";
import { partitionExportableBots, resolveStorePublishCapability } from "./botStoreRoles.logic.ts";

// B2 · 3-Way Semantic Merge Conflict Decision Card & Rollback / Detach Modal

export function BotPackUpdateMergeModal({
  pack,
  plan,
  onClose,
  onApplied,
  onRolledBack,
  onDetached,
}: {
  readonly pack: BotPackLockRecord;
  readonly plan: BotPackUpdatePlan;
  readonly onClose: () => void;
  readonly onApplied: () => Promise<void>;
  readonly onRolledBack: () => Promise<void>;
  readonly onDetached: () => Promise<void>;
}) {
  const api = useBotvisApi();
  const t = useBotvisText();

  const [choices, setChoices] = useState<Record<string, BotPackMergeConflictResolution>>(() => {
    const init: Record<string, BotPackMergeConflictResolution> = {};
    for (const c of plan.conflicts) init[c.id] = "merge_both";
    return init;
  });
  const [customTexts, setCustomTexts] = useState<Record<string, string>>({});
  const [confirmStructural, setConfirmStructural] = useState(
    !plan.structuralChanges.requiresExplicitConfirm,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [acceptedDataManifest, setAcceptedDataManifest] = useState<BotPackManifestV2 | null>(null);
  const dataChanged =
    JSON.stringify(pack.dataModels ?? []) !== JSON.stringify(plan.targetManifest.dataModels ?? []);
  const dataApproved = acceptedDataManifest === plan.targetManifest;

  const isProtectedPack =
    plan.protectionMode === "store_protected" || pack.protectionMode === "store_protected";

  const handleApply = async () => {
    setBusy("apply");
    setError(null);
    try {
      const resolutions: BotPackMergeResolutionChoice[] = plan.conflicts.map((c) => ({
        conflictId: c.id,
        resolution: choices[c.id] ?? "keep_local",
        customText: choices[c.id] === "custom" ? customTexts[c.id] : undefined,
      }));
      await api.applyBotPackUpdate(pack.packInstanceId, {
        ...(isProtectedPack
          ? { cloudSlug: pack.slug, targetManifest: plan.targetManifest }
          : { targetManifest: plan.targetManifest }),
        resolutions,
        confirmStructuralChanges: confirmStructural,
        ...(dataChanged && dataApproved
          ? { acceptedDataModels: plan.targetManifest.dataModels ?? [] }
          : {}),
      });
      await onApplied();
      onClose();
    } catch (err) {
      if (isBotStoreAuthRequiredError(err)) {
        setError(
          t(
            "Please sign in to your Botvis account before updating apps from the store.",
            "请先登录 Botvis 账号后再下载更新应用商店中的应用。",
          ),
        );
        openBotvisWelcomeOnboarding();
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(null);
    }
  };

  const handleRollback = async () => {
    setBusy("rollback");
    setError(null);
    try {
      await api.rollbackBotPackUpdate(pack.packInstanceId);
      await onRolledBack();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleDetach = async () => {
    setBusy("detach");
    setError(null);
    try {
      await api.detachBotPack(pack.packInstanceId);
      await onDetached();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-bot-pack-update-dialog=""
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
    >
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="flex items-center gap-2">
            <ArrowUpCircleIcon className="size-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">
              {t(
                `Update App · ${pack.name} (v${plan.currentVersion} → v${plan.targetVersion})`,
                `更新应用 · ${pack.name}（v${plan.currentVersion} → v${plan.targetVersion}）`,
              )}
            </h3>
          </div>
          <Button size="icon-xs" variant="ghost" onClick={onClose}>
            <XIcon className="size-4" />
          </Button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
          {error ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-2.5 text-destructive-foreground">
              {error}
            </div>
          ) : null}

          {isProtectedPack ? (
            <section className="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/8 p-3 text-amber-800 dark:text-amber-300">
              <LockIcon className="mt-0.5 size-3.5 shrink-0" />
              <div>
                <div className="font-semibold">
                  {t(
                    "Verified App Update (Your Settings & Data Stay Safe)",
                    "官方正版安全更新（你的个人设置与数据保持不变）",
                  )}
                </div>
                <p className="mt-0.5 text-[11px] leading-relaxed">
                  {t(
                    "This update upgrades the app's built-in capabilities while keeping your Personal Rules, memories, and local data intact. Turning off store updates only stops future upgrades without affecting your current setup.",
                    "本次更新只会升级应用本身的内置能力，你的「个性化补充规则」、对话记忆与本地数据都会完整保留。如果选择停止接收更新，只是不再同步商店新版，不会影响现有使用。",
                  )}
                </p>
              </div>
            </section>
          ) : null}

          {dataChanged ? (
            <section className="space-y-3 rounded-xl border border-border p-3">
              <h4 className="font-semibold">{t("Data Hub access", "数据中心授权")}</h4>
              <p className="text-muted-foreground">
                {t(
                  "Only the primary Bot gets access to the selected tables. Uninstalling keeps your data.",
                  "仅主 Bot 获得所选表的权限。卸载后保留数据。",
                )}
              </p>
              {(plan.targetManifest.dataModels ?? []).map((model) => (
                <div key={model.id} className="space-y-1">
                  <div className="font-medium">
                    {model.name} ·{" "}
                    {model.access === "write"
                      ? t("Read and write", "读写")
                      : t("Read only", "只读")}
                  </div>
                  {model.fields.map((field) => (
                    <div key={field.id} className="text-muted-foreground">
                      {field.name}
                      {field.required ? " *" : ""} · {field.type}
                      {field.options?.length ? ` · ${field.options.join(" / ")}` : ""}
                      {field.targetTableId
                        ? ` · ${field.targetSpaceId ?? ""}/${field.targetTableId}`
                        : ""}
                    </div>
                  ))}
                </div>
              ))}
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={dataApproved}
                  onChange={(event) =>
                    setAcceptedDataManifest(event.target.checked ? plan.targetManifest : null)
                  }
                />
                {t("Allow these changes and table permissions", "同意以上表结构变更和访问权限")}
              </label>
            </section>
          ) : null}

          {/* Layer 1: User-Private Protection */}
          <section className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3">
            <div className="font-semibold text-emerald-700 dark:text-emerald-300">
              {t("Preserved During Update (Never Overwritten)", "以下内容会完整保留，更新不会覆盖")}
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {plan.userPrivateProtected.map((item) => (
                <Badge key={item} variant="success" size="sm">
                  {item}
                </Badge>
              ))}
            </div>
          </section>

          {/* Layer 2 & 3 Summary */}
          <section className="rounded-xl border border-border bg-background/60 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-foreground">
                {plan.conflicts.length > 0
                  ? t(
                      `Update preview: ${plan.autoMergedSectionsCount} item(s) ready to update automatically, ${plan.conflicts.length} change(s) need your choice`,
                      `更新预览：已自动准备 ${plan.autoMergedSectionsCount} 项内容更新，另有 ${plan.conflicts.length} 处改动需要你选择保留方式`,
                    )
                  : t(
                      `Update preview: ${plan.autoMergedSectionsCount} item(s) ready to update automatically with no conflicts`,
                      `更新预览：已自动准备 ${plan.autoMergedSectionsCount} 项内容更新，无冲突可直接更新`,
                    )}
              </span>
              <Badge variant="outline" size="sm">
                {plan.mergeEngine === "llm_semantic"
                  ? t("Smart Merge", "智能合并")
                  : t("Auto Merge", "自动合并")}
              </Badge>
            </div>
          </section>

          {/* Structured Conflict Decision Cards */}
          {plan.conflicts.length > 0 ? (
            <section className="space-y-3" data-bot-pack-conflicts="">
              {plan.conflicts.map((conflict) => {
                const selected = choices[conflict.id] ?? "keep_local";
                return (
                  <div
                    key={conflict.id}
                    data-conflict-card={conflict.id}
                    className="space-y-2.5 rounded-xl border border-amber-500/40 bg-card p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold text-foreground">
                          {conflict.botName} · {conflict.sectionHeading}
                        </span>
                        <span className="ml-2 text-[11px] text-muted-foreground">
                          ({conflict.field} / {conflict.itemKey})
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {(
                          [
                            { value: "keep_local", label: t("Keep Mine", "保留我的") },
                            { value: "use_upstream", label: t("Use New Version", "使用新版") },
                            { value: "merge_both", label: t("Keep Both", "合并保留") },
                            { value: "custom", label: t("Custom", "自定义") },
                          ] as const
                        ).map((opt) => (
                          <Button
                            key={opt.value}
                            size="xs"
                            variant={selected === opt.value ? "default" : "outline"}
                            onClick={() =>
                              setChoices((prev) => ({ ...prev, [conflict.id]: opt.value }))
                            }
                          >
                            {opt.label}
                          </Button>
                        ))}
                      </div>
                    </div>

                    <p className="text-[11px] text-muted-foreground">{conflict.reason}</p>

                    <div className="grid gap-2 md:grid-cols-2">
                      <div className="rounded-lg border border-border bg-muted/30 p-2">
                        <div className="mb-1 text-[10px] font-semibold text-muted-foreground">
                          {t("Your Current Version", "你当前的设置")}
                        </div>
                        <pre className="max-h-36 overflow-auto whitespace-pre-wrap font-mono text-[11px]">
                          {conflict.localText || "(empty)"}
                        </pre>
                      </div>
                      <div className="rounded-lg border border-border bg-primary/5 p-2">
                        <div className="mb-1 text-[10px] font-semibold text-primary">
                          {t("New Store Version", "商店新版内容")}
                        </div>
                        <pre className="max-h-36 overflow-auto whitespace-pre-wrap font-mono text-[11px]">
                          {conflict.upstreamText || "(empty)"}
                        </pre>
                      </div>
                    </div>

                    {selected === "custom" ? (
                      <Textarea
                        rows={4}
                        value={customTexts[conflict.id] ?? conflict.suggestedMergeText}
                        onChange={(e) =>
                          setCustomTexts((prev) => ({ ...prev, [conflict.id]: e.target.value }))
                        }
                      />
                    ) : null}
                  </div>
                );
              })}
            </section>
          ) : null}

          {/* Layer 4: Structural & Permission Changes */}
          {plan.structuralChanges.requiresExplicitConfirm ? (
            <section className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/8 p-3.5">
              <div className="flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-300">
                <ShieldAlertIcon className="size-4" />
                <span>{t("Review New Changes", "新版变更确认")}</span>
              </div>
              {plan.structuralChanges.addedRequiredConnectors.length > 0 ? (
                <div>
                  {t("New required tools or connectors: ", "新增所需工具或连接器：")}
                  {plan.structuralChanges.addedRequiredConnectors.join(", ")}
                </div>
              ) : null}
              {plan.structuralChanges.addedPermissions.length > 0 ? (
                <div>
                  {t("New permissions: ", "新增权限说明：")}
                  {plan.structuralChanges.addedPermissions.join(", ")}
                </div>
              ) : null}
              {plan.structuralChanges.upstreamRemovedMembers.length > 0 ? (
                <div>
                  {t(
                    "Removed in this version (your existing Bots will NOT be deleted; you can keep or remove them anytime): ",
                    "新版已下线以下助手成员（不会自动删除你本地已有的助手，可自行决定保留或移除）：",
                  )}
                  {plan.structuralChanges.upstreamRemovedMembers.map((m) => m.name).join("、")}
                </div>
              ) : null}
              <label className="mt-2 flex items-center gap-2 font-medium text-foreground">
                <input
                  type="checkbox"
                  checked={confirmStructural}
                  onChange={(e) => setConfirmStructural(e.target.checked)}
                />
                <span>
                  {t("I have reviewed and approve these changes", "我已了解并同意以上新版变更")}
                </span>
              </label>
            </section>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/25 px-5 py-3">
          <div className="flex items-center gap-2">
            {pack.rollbackSnapshots.length > 0 ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void handleRollback()}
              >
                <RotateCcwIcon className="size-3.5" />
                <span>{t("Restore Previous Version", "恢复到上一版本")}</span>
              </Button>
            ) : null}
            <Button
              size="xs"
              variant="ghost"
              disabled={busy !== null}
              onClick={() => void handleDetach()}
            >
              <UnlinkIcon className="size-3.5" />
              <span>{t("Stop Store Updates", "停止接收商店更新")}</span>
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <Button size="xs" variant="outline" onClick={onClose}>
              {t("Cancel", "取消")}
            </Button>
            <Button
              size="xs"
              disabled={
                busy !== null ||
                (dataChanged && !dataApproved) ||
                (plan.structuralChanges.requiresExplicitConfirm && !confirmStructural)
              }
              onClick={() => void handleApply()}
            >
              <ArrowUpCircleIcon className="size-3.5" />
              <span>
                {busy === "apply"
                  ? t("Backing up & updating...", "正在备份并更新...")
                  : t("Update Now", "立即更新")}
              </span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

// B3 · Reference-Counted Clean Uninstall Modal

export function BotPackUninstallModal({
  plan,
  onClose,
  onUninstalled,
}: {
  readonly plan: BotPackUninstallPlan;
  readonly onClose: () => void;
  readonly onUninstalled: () => Promise<void>;
}) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const [dataDisposition, setDataDisposition] = useState<"backup" | "purge">("backup");
  const [memoryDisposition, setMemoryDisposition] = useState<"backup" | "purge">("backup");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConfirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.uninstallBotPack(plan.packInstanceId, { dataDisposition, memoryDisposition });
      await onUninstalled();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-bot-pack-uninstall-dialog=""
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
    >
      <div className="flex w-full max-w-lg flex-col gap-4 rounded-2xl border border-border bg-card p-5 shadow-2xl text-xs">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Trash2Icon className="size-4 text-destructive" />
            <h3 className="text-sm font-semibold text-foreground">
              {t(`Uninstall App · ${plan.packName}`, `卸载应用 · ${plan.packName}`)}
            </h3>
          </div>
          <Button size="icon-xs" variant="ghost" onClick={onClose}>
            <XIcon className="size-4" />
          </Button>
        </div>

        {error ? (
          <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-2 text-destructive-foreground">
            {error}
          </div>
        ) : null}

        <div className="space-y-2 rounded-lg border border-border bg-background/60 p-3">
          <div>{t("Will remove this app's resources:", "将移除该应用专属内容：")}</div>
          <ul className="list-disc pl-4 space-y-1 text-muted-foreground">
            <li>
              {t(`Bots (${plan.botNames.length}): `, `专属 Bot（${plan.botNames.length} 个）：`)}
              {plan.botNames.join("、")}
            </li>
            <li>
              {t(
                `Schedules: ${plan.scheduleCount}, Quick Commands: ${plan.quickCommandCount}, External Triggers: ${plan.webhookCount}`,
                `定时任务 ${plan.scheduleCount} 个、快捷命令 ${plan.quickCommandCount} 个、外部触发 ${plan.webhookCount} 个`,
              )}
            </li>
          </ul>
        </div>

        {plan.connectors.length > 0 ? (
          <div className="space-y-1.5 rounded-lg border border-border bg-background/60 p-3">
            <div className="font-medium text-foreground">
              {t("Connected Tools & Connectors", "关联工具与连接器处理方式")}
            </div>
            {plan.connectors.map((c) => (
              <div key={c.connectorRef} className="flex items-center justify-between gap-2">
                <span className="font-mono">{c.connectorRef}</span>
                <Badge variant={c.action === "keep_shared" ? "success" : "secondary"} size="sm">
                  {c.action === "keep_shared"
                    ? t("Kept (used by other apps)", "其他应用也在用，继续保留")
                    : t("Removed (only used here)", "仅本应用使用，一并清理")}
                </Badge>
              </div>
            ))}
          </div>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 rounded-lg border border-border p-2.5">
            <div className="font-medium text-foreground">
              {t("App Local Data", "应用本地业务数据")}
            </div>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                checked={dataDisposition === "backup"}
                onChange={() => setDataDisposition("backup")}
              />
              <span>{t("Keep backup", "保留备份")}</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                checked={dataDisposition === "purge"}
                onChange={() => setDataDisposition("purge")}
              />
              <span>{t("Purge completely", "彻底清空")}</span>
            </label>
          </div>
          <div className="space-y-1.5 rounded-lg border border-border p-2.5">
            <div className="font-medium text-foreground">
              {t(`Bot Memories (${plan.memoryCount})`, `Bot 专属记忆（${plan.memoryCount} 条）`)}
            </div>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                checked={memoryDisposition === "backup"}
                onChange={() => setMemoryDisposition("backup")}
              />
              <span>{t("Keep backup", "保留备份")}</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                checked={memoryDisposition === "purge"}
                onChange={() => setMemoryDisposition("purge")}
              />
              <span>{t("Purge completely", "彻底清空")}</span>
            </label>
          </div>
        </div>

        <div className="flex justify-end gap-2">
          <Button size="xs" variant="outline" onClick={onClose}>
            {t("Cancel", "取消")}
          </Button>
          <Button
            size="xs"
            variant="destructive"
            disabled={busy}
            onClick={() => void handleConfirm()}
          >
            <Trash2Icon className="size-3.5" />
            <span>
              {busy ? t("Uninstalling...", "正在卸载...") : t("Confirm Uninstall", "确认卸载")}
            </span>
          </Button>
        </div>
      </div>
    </div>
  );
}

// B3 · 1-Minute Smoke Test Modal

export function BotPackSmokeTestModal({
  packName,
  result,
  onClose,
}: {
  readonly packName: string;
  readonly result: BotPackSmokeTestResult;
  readonly onClose: () => void;
}) {
  const t = useBotvisText();
  return (
    <div
      role="dialog"
      aria-modal="true"
      data-bot-pack-smoke-dialog=""
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
    >
      <div className="flex w-full max-w-lg flex-col gap-4 rounded-2xl border border-border bg-card p-5 shadow-2xl text-xs">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <PlayIcon className="size-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">
              {t(`App Health Check · ${packName}`, `应用运行自检报告 · ${packName}`)}
            </h3>
            <Badge variant={result.ok ? "success" : "error"} size="sm">
              {result.ok ? t("PASSED", "全部通过") : t("ISSUES FOUND", "存在异常")}
            </Badge>
          </div>
          <Button size="icon-xs" variant="ghost" onClick={onClose}>
            <XIcon className="size-4" />
          </Button>
        </div>

        <div className="space-y-2">
          {result.steps.map((step) => (
            <div
              key={step.id}
              className="flex items-start justify-between gap-2 rounded-lg border border-border bg-background/60 p-2.5"
            >
              <div>
                <div className="font-medium text-foreground">{step.label}</div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">{step.detail}</div>
              </div>
              <Badge
                variant={
                  step.status === "pass" ? "success" : step.status === "warn" ? "warning" : "error"
                }
                size="sm"
              >
                {step.status === "pass" ? (
                  <CheckCircle2Icon className="size-3" />
                ) : (
                  <AlertTriangleIcon className="size-3" />
                )}
              </Badge>
            </div>
          ))}
        </div>

        <div className="flex justify-end">
          <Button size="xs" onClick={onClose}>
            {t("Done", "关闭")}
          </Button>
        </div>
      </div>
    </div>
  );
}

// B4 · Packager & Sanitizer + .botpack Export / Cloud Publish Wizard Modal

export function BotPackExportPublishModal({
  bots,
  canPublishCloud,
  accountState,
  onClose,
  onSwitchToAssistantPublish,
  onPublished,
}: {
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly canPublishCloud: boolean;
  readonly accountState?: BotvisAccountState | null | undefined;
  readonly onClose: () => void;
  readonly onSwitchToAssistantPublish: (botIds: ReadonlyArray<string>) => void;
  readonly onPublished: (message: string) => Promise<void>;
}) {
  const api = useBotvisApi();
  const t = useBotvisText();

  const { exportable, protectedBots } = partitionExportableBots(bots);
  const publishCapability = resolveStorePublishCapability(accountState);
  const allowCloudPublish = accountState ? publishCapability.canPublish : canPublishCloud;

  const [selectedBotIds, setSelectedBotIds] = useState<string[]>(() => {
    const first = exportable.find((b) => b.id !== "bot-default") ?? exportable[0];
    return first ? [first.id] : [];
  });
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [version, setVersion] = useState("1.0.0");
  const category = "general";
  const [description, setDescription] = useState("");
  const [changelog, setChangelog] = useState("Initial release");
  const [preview, setPreview] = useState<BotPackSanitizePreviewResult | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggleBot = (botId: string) => {
    setSelectedBotIds((prev) =>
      prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId],
    );
    setPreview(null);
  };

  const handleRunSanitize = async () => {
    if (selectedBotIds.length === 0) {
      setError(t("Select at least one Bot.", "请至少选择一个 Bot。"));
      return;
    }
    setBusy("sanitize");
    setError(null);
    try {
      const res = await api.previewSanitizedBotPack({
        botIds: selectedBotIds,
        name: name.trim() || undefined,
        slug: slug.trim() || undefined,
        version: version.trim() || "1.0.0",
        category,
        description: description.trim() || undefined,
        changelog: changelog.trim() || undefined,
      });
      setPreview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleDownloadBotpack = async () => {
    setBusy("export");
    setError(null);
    try {
      const res = await api.exportBotPackBundle(
        preview ? { manifest: preview.manifest } : { botIds: selectedBotIds },
      );
      const blob = new Blob([JSON.stringify(res.bundle, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      await onPublished(
        t(`Exported ${res.filename} successfully.`, `已清理隐私信息并导出离线包 ${res.filename}。`),
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-bot-pack-export-dialog=""
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl text-xs">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="flex items-center gap-2">
            <CloudUploadIcon className="size-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">
              {t(
                "Export & Share · Save Offline Package or Publish to Store",
                "打包分享 · 导出离线包或上架应用商店",
              )}
            </h3>
          </div>
          <Button size="icon-xs" variant="ghost" onClick={onClose}>
            <XIcon className="size-4" />
          </Button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {error ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-2.5 text-destructive-foreground">
              {error}
            </div>
          ) : null}

          <div className="space-y-1.5">
            <div className="font-medium text-foreground">
              {t(
                `Select Local Bots to Package (${selectedBotIds.length} selected, choose 2+ for Multi-Bot Cluster)`,
                `选择要打包的本地 Bot（已选 ${selectedBotIds.length} 个；多选自动打包为多 Bot 协同集群）`,
              )}
            </div>
            {exportable.length === 0 ? (
              <div className="rounded-lg border border-border bg-muted/30 p-2.5 text-[11px] text-muted-foreground">
                {t(
                  "No exportable local Bots available. Verified store apps cannot be exported or republished.",
                  "暂无可导出的本地自建助手（商店正版应用不支持导出或再次发布）。",
                )}
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {exportable.map((bot) => {
                  const active = selectedBotIds.includes(bot.id);
                  return (
                    <Button
                      key={bot.id}
                      size="xs"
                      variant={active ? "default" : "outline"}
                      onClick={() => toggleBot(bot.id)}
                    >
                      {bot.name}
                    </Button>
                  );
                })}
              </div>
            )}
            {protectedBots.length > 0 ? (
              <div
                data-protected-bots-non-exportable=""
                className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px] text-muted-foreground"
              >
                <span className="inline-flex items-center gap-1 font-medium">
                  <LockIcon className="size-3 text-amber-500" />
                  {t("Store Apps (Cannot Be Exported):", "商店正版应用（不支持导出或再发布）：")}
                </span>
                {protectedBots.map((bot) => (
                  <Badge key={bot.id} variant="outline" size="sm" className="opacity-70">
                    <LockIcon className="mr-1 size-2.5" />
                    {bot.name}
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>

          {accountState && publishCapability.mode === "developer_role_required" ? (
            <div
              data-developer-role-required-banner=""
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/8 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300"
            >
              <div>
                <span className="font-semibold">
                  {t(
                    "Store publishing requires Certified Developer status.",
                    "仅认证开发者可上架到官方商城（普通用户仍可自由导出 .botpack 离线分享）。",
                  )}
                </span>
                {publishCapability.developerApplication?.status === "pending" ? (
                  <span className="ml-1.5">
                    {t("Application status: Pending Review.", "认证申请状态：待审核。")}
                  </span>
                ) : publishCapability.developerApplication?.status === "rejected" ? (
                  <span className="ml-1.5">
                    {t(
                      `Application rejected: ${publishCapability.developerApplication.reviewNote ?? "see account"}`,
                      `认证已驳回：${publishCapability.developerApplication.reviewNote ?? "请前往官网查看"}`,
                    )}
                  </span>
                ) : null}
              </div>
              <a
                href={publishCapability.applyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-background px-2 py-1 font-medium text-foreground hover:bg-accent"
              >
                <span>{t("Apply at /account", "前往官网 /account 申请认证")}</span>
                <ExternalLinkIcon className="size-3" />
              </a>
            </div>
          ) : accountState && publishCapability.mode === "review_required" ? (
            <div className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-[11px] text-muted-foreground">
              {t(
                "🟦 Certified Developer: Submissions enter admin review before going live (existing published versions stay unaffected).",
                "🟦 认证开发者：提交上架/更新后将进入管理员审核（审核期间线上旧版不受影响）。",
              )}
            </div>
          ) : accountState && publishCapability.mode === "official_direct" ? (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3 py-2 text-[11px] text-emerald-700 dark:text-emerald-300">
              {t(
                "👑 Official Admin: Direct publish enabled without review as Botvis Official.",
                "👑 官方管理员：支持免审直发「👑 官方出品」包。",
              )}
            </div>
          ) : null}

          <div className="grid gap-2.5 sm:grid-cols-3">
            <Input
              size="sm"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("App Name (optional)", "应用名称（留空沿用当前名称）")}
            />
            <Input
              size="sm"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder={t("Short ID (e.g. ecom-pack)", "英文标识（如 ecom-pack）")}
            />
            <Input
              size="sm"
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              placeholder="1.0.0"
            />
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <Input
              size="sm"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("Description", "简要介绍")}
            />
            <Input
              size="sm"
              value={changelog}
              onChange={(e) => setChangelog(e.target.value)}
              placeholder={t("Changelog", "更新日志")}
            />
          </div>

          <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 p-3">
            <div>
              <div className="font-medium text-foreground">
                {t(
                  "Step 1 · Check & Hide Private Info",
                  "第一步 · 自动检查并隐藏个人路径、密钥等隐私信息",
                )}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t(
                  "Automatically hides personal paths, private names, emails, and keys, and converts model choices into recommended tiers.",
                  "自动隐藏本机路径、私有项目名、邮箱与密钥，并将你的模型选择转为通用推荐档位。",
                )}
              </div>
            </div>
            <Button size="xs" disabled={busy !== null} onClick={() => void handleRunSanitize()}>
              {busy === "sanitize"
                ? t("Checking...", "检查中...")
                : t("Run Privacy Check", "开始隐私检查")}
            </Button>
          </div>

          {preview ? (
            <section className="space-y-2.5 rounded-xl border border-emerald-500/35 bg-emerald-500/5 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-foreground">
                  {t(
                    `Ready to Export (${preview.manifest.kind === "cluster" ? "Multi-Bot Suite" : "Single Bot"}, ${preview.manifest.bots.length} member(s), recommended tier: ${preview.abstractedModelTier})`,
                    `隐私检查已通过（${preview.manifest.kind === "cluster" ? "多助手套件" : "单助手"} · ${preview.manifest.bots.length} 个成员 · 推荐档位 ${preview.abstractedModelTier}）`,
                  )}
                </div>
                <Badge variant="success" size="sm">
                  {t(
                    `${preview.findings.length} private item(s) hidden`,
                    `已隐藏 ${preview.findings.length} 处隐私信息`,
                  )}
                </Badge>
              </div>
              {preview.findings.length > 0 ? (
                <div className="max-h-44 space-y-1.5 overflow-auto">
                  {preview.findings.map((f) => (
                    <div
                      key={f.id}
                      className="rounded-md border border-border/70 bg-card px-2.5 py-1.5 text-[11px]"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-foreground">
                          [{f.category}] {f.memberLogicalKey}.{f.field}
                        </span>
                        <span className="text-muted-foreground">{f.reason}</span>
                      </div>
                      <div className="mt-1 font-mono text-[10px]">
                        <span className="text-destructive line-through">{f.original}</span>
                        {" → "}
                        <span className="text-emerald-600 dark:text-emerald-400">
                          {f.replacement}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-[11px] text-muted-foreground">
                  {t(
                    "No private paths or secrets detected. Safe to export or publish.",
                    "未发现个人隐私或密钥泄露风险，可直接导出或发布。",
                  )}
                </div>
              )}
            </section>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/25 px-5 py-3">
          <Button size="xs" variant="outline" onClick={onClose}>
            {t("Cancel", "取消")}
          </Button>
          <div className="flex items-center gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={busy !== null || selectedBotIds.length === 0}
              onClick={() => void handleDownloadBotpack()}
            >
              <DownloadIcon className="size-3.5" />
              <span>{t("Export .botpack File", "导出 .botpack 离线包")}</span>
            </Button>
            <Button
              size="xs"
              disabled={busy !== null || selectedBotIds.length === 0 || !allowCloudPublish}
              onClick={() => onSwitchToAssistantPublish(selectedBotIds)}
            >
              <CloudUploadIcon className="size-3.5" />
              <span>
                {allowCloudPublish
                  ? t("Publish via Botvis Chat", "通过 Botvis 对话上架云端")
                  : publishCapability.mode === "developer_role_required"
                    ? t("Certified Developers Only", "仅认证开发者可上架")
                    : t("Sign in to Publish", "登录后可上架云端")}
              </span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
