import { useCallback, useMemo, useRef, useState } from "react";
import {
  AlertTriangleIcon,
  AppWindowIcon,
  DatabaseBackupIcon,
  DownloadIcon,
  FileDiffIcon,
  GitBranchIcon,
  GlobeIcon,
  HistoryIcon,
  PackageIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  RocketIcon,
  RotateCcwIcon,
  ScrollTextIcon,
  ServerIcon,
  SparklesIcon,
  SquareIcon,
  Trash2Icon,
  UploadIcon,
  WrenchIcon,
} from "lucide-react";
import type {
  BotPackPreviewResult,
  BusinessDatabaseBackupRecord,
  BusinessDatabaseStatus,
  ManagedSystem,
  ManagedSystemLogEntry,
  ManagedSystemMcpAccessPolicy,
  ManagedSystemReleaseMetadata,
  ManagedSystemRepoDiff,
  ManagedSystemStack,
  ManagedSystemUpgradeDecisionChoice,
  ManagedSystemUpgradeSession,
} from "@botvis/contracts";

import { managedAppFailure } from "@t3tools/client-runtime/configuration-repair";
import { ManagedAppFailure } from "./ManagedAppLauncher.tsx";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { openSessionWindow } from "~/lib/openSessionWindow";
import {
  openBotvisAppDiagnosticModal,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { BotPackInstallConfirmCard } from "./BotPackInstallConfirmCard.tsx";
import {
  BotSystemOnboardingCard,
  buildManagedSystemOnboardingPrompt,
  buildOneOffScriptOnboardingPrompt,
} from "./BotSystemOnboardingCard.tsx";
import { BotSystemUpgradeDecisionCard } from "./BotSystemUpgradeDecisionCard.tsx";
import { EmbeddedAppView } from "./EmbeddedAppView.tsx";

export interface BotManagedSystemsPanelProps {
  readonly botId: string;
  readonly onSendPrompt?: ((text: string) => void) | undefined;
  readonly onInsertPrompt?: ((text: string) => void) | undefined;
}

const CUSTOM_STACK_WARNING_ZH =
  "自定义技术栈可能无法自动内嵌管理界面、自动适配反代路径或自动注册 /mcp 工具。";
const CUSTOM_STACK_WARNING_EN =
  "Custom stacks may not support automatic same-origin iframe embedding, proxy base path routing, or automatic /mcp tool discovery.";

export function BotManagedSystemsPanel({
  botId,
  onSendPrompt,
  onInsertPrompt,
}: BotManagedSystemsPanelProps) {
  const t = useBotvisText();
  const api = useBotvisApi();
  const primaryEnvId = useBotvisEnvironmentId();
  const { selectedConversationByBot } = useBotvisStore();

  const [systems, setSystems] = useState<ManagedSystem[]>([]);
  const [dbStatus, setDbStatus] = useState<BusinessDatabaseStatus | null>(null);
  const [scopeFilter, setScopeFilter] = useState<"bot" | "all">("bot");
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [launchError, setLaunchError] = useState<{
    id: string;
    message: string;
    updatedAt: string;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Embedded App View state
  const [embeddedSystemId, setEmbeddedSystemId] = useState<string | null>(null);
  const autoOpenedBotIdRef = useRef<string | null>(null);

  // Logs & Diff drawer state
  const [logsSystemId, setLogsSystemId] = useState<string | null>(null);
  const [logs, setLogs] = useState<ManagedSystemLogEntry[]>([]);
  const [diffSystemId, setDiffSystemId] = useState<string | null>(null);
  const [diffDetail, setDiffDetail] = useState<ManagedSystemRepoDiff | null>(null);
  const [confirmRevertSystemId, setConfirmRevertSystemId] = useState<string | null>(null);
  const [confirmRestoreBackupId, setConfirmRestoreBackupId] = useState<string | null>(null);

  // Phase 3: Bot Pack v2 import/export, historical releases, and upgrade decision sessions
  const [packPreview, setPackPreview] = useState<BotPackPreviewResult | null>(null);
  const [packArchiveBase64, setPackArchiveBase64] = useState<string | null>(null);
  const [releasesBySystem, setReleasesBySystem] = useState<
    Record<string, ManagedSystemReleaseMetadata[]>
  >({});
  const [openReleasesSystemId, setOpenReleasesSystemId] = useState<string | null>(null);
  const [pendingUpgradeBySystem, setPendingUpgradeBySystem] = useState<
    Record<string, ManagedSystemUpgradeSession | null>
  >({});
  const [reportableSystemIds, setReportableSystemIds] = useState<Record<string, boolean>>({});

  // Create form & AI guide state
  const [createOpen, setCreateOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newStack, setNewStack] = useState<ManagedSystemStack>("botvis-golden-v1");
  const [confirmCustomStack, setConfirmCustomStack] = useState(false);
  const [newAutoStart, setNewAutoStart] = useState(true);
  const [newLanExposed, setNewLanExposed] = useState(false);
  const [newLanPasscode, setNewLanPasscode] = useState("");
  const [newMcpPolicy, setNewMcpPolicy] = useState<ManagedSystemMcpAccessPolicy>("workspace");

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [list, db] = await Promise.all([
        api.listManagedSystems(scopeFilter === "bot" ? botId : undefined),
        api.getBusinessDbStatus().catch(() => null),
      ]);
      setSystems(list);
      setDbStatus(db);
      if (
        scopeFilter === "bot" &&
        autoOpenedBotIdRef.current !== botId &&
        list.length === 1 &&
        list[0]?.status === "running" &&
        list[0]?.embeddable
      ) {
        autoOpenedBotIdRef.current = botId;
        setEmbeddedSystemId(list[0].id);
      }
      const pendingPairs = await Promise.all(
        list
          .filter((sys) => Boolean(sys.pendingUpgradeSessionId))
          .map(async (sys) => {
            try {
              const sessions = await api.listManagedSystemUpgradeSessions(sys.id);
              const pending = sessions.find((s) => s.status === "awaiting_decision") ?? null;
              return [sys.id, pending] as const;
            } catch {
              return [sys.id, null] as const;
            }
          }),
      );
      setPendingUpgradeBySystem(Object.fromEntries(pendingPairs));
      const failingSystems = list.filter(
        (sys) => sys.status === "error" || sys.status === "unhealthy" || Boolean(sys.lastError),
      );
      if (failingSystems.length > 0) {
        const incidentChecks = await Promise.all(
          failingSystems.map(async (sys) => {
            try {
              const inc = await api.resolveBotStoreIncident({ systemId: sys.id });
              return [sys.id, inc.canReportToDeveloper] as const;
            } catch {
              return [sys.id, false] as const;
            }
          }),
        );
        setReportableSystemIds(Object.fromEntries(incidentChecks));
      } else {
        setReportableSystemIds({});
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [api, botId, scopeFilter]);

  useBotvisRefreshEffect(loadData);

  const embeddedSystem = useMemo(
    () => (embeddedSystemId ? (systems.find((s) => s.id === embeddedSystemId) ?? null) : null),
    [embeddedSystemId, systems],
  );

  const handleCreate = async () => {
    if (!newName.trim() || !newSlug.trim()) {
      setErrorMsg(t("Name and slug are required", "请填写系统名称与英文标识 (slug)"));
      return;
    }
    if (newStack === "custom" && !confirmCustomStack) {
      setErrorMsg(t(CUSTOM_STACK_WARNING_EN, CUSTOM_STACK_WARNING_ZH));
      return;
    }
    setBusyId("create");
    setErrorMsg(null);
    try {
      await api.createManagedSystem({
        botId,
        name: newName.trim(),
        slug: newSlug.trim(),
        description: newDesc.trim() || null,
        stack: newStack,
        confirmCustomStack: newStack === "custom" ? confirmCustomStack : undefined,
        autoStart: newAutoStart,
        lanExposed: newLanExposed,
        lanPasscode: newLanPasscode.trim() || null,
        mcpAccessPolicy: newMcpPolicy,
        autoStartNow: newStack === "botvis-golden-v1",
      });
      setCreateOpen(false);
      setNewName("");
      setNewSlug("");
      setNewDesc("");
      setNewStack("botvis-golden-v1");
      setConfirmCustomStack(false);
      setNewLanPasscode("");
      setNoticeMsg(t("Managed system created", "关联系统已创建并完成初始化"));
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleAction = async (
    systemId: string,
    action: "start" | "stop" | "restart" | "delete",
  ) => {
    setBusyId(systemId);
    setErrorMsg(null);
    try {
      if (action === "start" || action === "restart") {
        setLaunchError(null);
        const result =
          action === "start"
            ? await api.startManagedSystem(systemId)
            : await api.restartManagedSystem(systemId);
        setSystems((current) => current.map((sys) => (sys.id === systemId ? result : sys)));
      } else if (action === "stop") await api.stopManagedSystem(systemId);
      else {
        await api.deleteManagedSystem(systemId, false);
        if (embeddedSystemId === systemId) setEmbeddedSystemId(null);
      }
      await loadData();
    } catch (err) {
      const system = systems.find((sys) => sys.id === systemId);
      if (system && (action === "start" || action === "restart")) {
        setLaunchError({ id: system.id, updatedAt: system.updatedAt, message: String(err) });
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleLan = async (sys: ManagedSystem) => {
    setBusyId(sys.id);
    setErrorMsg(null);
    try {
      await api.updateManagedSystem(sys.id, { lanExposed: !sys.lanExposed });
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleBackupSchema = async (slug?: string) => {
    setBusyId(slug ? `backup:${slug}` : "backup:full");
    setErrorMsg(null);
    try {
      const backup = await api.createBusinessDbBackup(
        slug ? { scope: "schema", slug } : { scope: "full" },
      );
      setNoticeMsg(t(`Backup saved: ${backup.fileName}`, `数据库备份已归档：${backup.fileName}`));
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRestoreBackup = async (backup: BusinessDatabaseBackupRecord) => {
    setBusyId(`restore:${backup.id}`);
    setErrorMsg(null);
    try {
      const res = await api.restoreBusinessDbBackup(backup.id, backup.slug ?? undefined);
      setConfirmRestoreBackupId(null);
      setNoticeMsg(
        t(
          `Restored ${res.restoredSchema ?? "all schemas"} (${res.restoredRows} row(s))`,
          `已恢复 ${res.restoredSchema ?? "全部 Schema"}（共恢复 ${res.restoredRows} 行数据）`,
        ),
      );
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleReleaseSystem = async (sys: ManagedSystem) => {
    setBusyId(`release:${sys.id}`);
    setErrorMsg(null);
    try {
      const res = await api.releaseManagedSystem(sys.id);
      setDiffSystemId((cur) => (cur === sys.id ? null : cur));
      setNoticeMsg(
        t(
          `Published ${sys.name} (${res.release.releaseId}), health probe passed.`,
          `「${sys.name}」已通过探活并发布新版 ${res.release.releaseId}。`,
        ),
      );
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleDiff = async (systemId: string) => {
    if (diffSystemId === systemId) {
      setDiffSystemId(null);
      return;
    }
    setBusyId(`diff:${systemId}`);
    setErrorMsg(null);
    try {
      const diff = await api.getManagedSystemDiff(systemId);
      setDiffDetail(diff);
      setDiffSystemId(systemId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRevertRepo = async (sys: ManagedSystem) => {
    setBusyId(`revert:${sys.id}`);
    setErrorMsg(null);
    try {
      await api.revertManagedSystemRepo(sys.id);
      setConfirmRevertSystemId(null);
      setDiffSystemId((cur) => (cur === sys.id ? null : cur));
      setNoticeMsg(
        t(`Reverted unreleased repo/ changes in ${sys.name}.`, `已撤销「${sys.name}」未发布修改。`),
      );
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRollbackRelease = async (sys: ManagedSystem, targetReleaseId?: string) => {
    setBusyId(`rollback:${sys.id}`);
    setErrorMsg(null);
    try {
      const res = await api.rollbackManagedSystemRelease(sys.id, targetReleaseId, {
        restoreSchema: true,
        revertGit: true,
      });
      setOpenReleasesSystemId(null);
      const schemaNote = res.restoredBackupId
        ? t(` + schema backup ${res.restoredBackupId}`, ` + Schema 快照 ${res.restoredBackupId}`)
        : "";
      setNoticeMsg(
        t(
          `Rolled back ${sys.name} to ${res.release.releaseId}${schemaNote}.`,
          `「${sys.name}」已完整回滚至 ${res.release.releaseId}${schemaNote}。`,
        ),
      );
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleReleases = async (sys: ManagedSystem) => {
    if (openReleasesSystemId === sys.id) {
      setOpenReleasesSystemId(null);
      return;
    }
    setBusyId(`releases:${sys.id}`);
    try {
      const list = await api.listManagedSystemReleases(sys.id);
      setReleasesBySystem((prev) => ({ ...prev, [sys.id]: list }));
      setOpenReleasesSystemId(sys.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleExportStandalone = async (sys: ManagedSystem) => {
    setBusyId(`export:${sys.id}`);
    setErrorMsg(null);
    try {
      const blob = (await api.exportManagedSystemStandalone(sys.id, {
        format: "zip",
        download: true,
      })) as Blob;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${sys.slug}-standalone.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNoticeMsg(
        t(
          `Exported standalone zero-lock-in deployment ZIP for ${sys.name}.`,
          `已导出「${sys.name}」独立部署包（含源码/Dockerfile/docker-compose/Schema SQL Dump/.env.example/README）。`,
        ),
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleExportBotPack = async (includeSource: boolean) => {
    setBusyId("pack:export");
    setErrorMsg(null);
    try {
      const packed = await api.exportBotPack({ botId, includeSource });
      const raw = atob(packed.archiveBase64);
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
      const blob = new Blob([bytes], { type: "application/zip" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = packed.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNoticeMsg(
        t(
          `Exported Bot Pack v2 (${packed.fileName})`,
          `已打包导出 Bot Pack v2（${packed.fileName}）`,
        ),
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleSelectPackFile = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setBusyId("pack:preview");
    setErrorMsg(null);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = "";
      for (const b of bytes) binary += String.fromCharCode(b);
      const base64 = btoa(binary);
      const preview = await api.previewBotPack(base64);
      setPackArchiveBase64(base64);
      setPackPreview(preview);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmInstallPack = async () => {
    if (!packArchiveBase64) return;
    setBusyId("pack:install");
    setErrorMsg(null);
    try {
      const res = await api.installOsBotPack({
        archiveBase64: packArchiveBase64,
        confirmedPermissions: true,
        autoStartNow: true,
      });
      setPackPreview(null);
      setPackArchiveBase64(null);
      setNoticeMsg(
        t(
          `Installed Bot Pack "${res.botName}" with ${res.systems.length} running system(s).`,
          `已完成 Bot Pack「${res.botName}」5 步安装并拉起 ${res.systems.length} 个关联系统。`,
        ),
      );
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleResolveUpgrade = async (
    sys: ManagedSystem,
    sessionId: string,
    input: {
      readonly choice: ManagedSystemUpgradeDecisionChoice;
      readonly resolutions?: Record<string, string> | undefined;
      readonly detach?: boolean | undefined;
    },
  ) => {
    setBusyId(`upgrade:${sessionId}`);
    setErrorMsg(null);
    try {
      const res = await api.resolveManagedSystemUpgradeSession(sys.id, sessionId, input);
      setNoticeMsg(
        res.rolledOver
          ? t(
              `Upgraded ${sys.name} to v${res.session.targetVersion} after passing all gates.`,
              `「${sys.name}」已通过全套门禁并切流至 v${res.session.targetVersion}。`,
            )
          : t(
              `Upgrade session updated (${res.session.status}); running version untouched.`,
              `升级会话已更新（${res.session.status}），运行中的旧版系统不受影响。`,
            ),
      );
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const dirtySystems = useMemo(
    () => systems.filter((sys) => Boolean(sys.hasUnreleasedChanges)),
    [systems],
  );
  const canTriggerAiGuide = Boolean(onSendPrompt || onInsertPrompt);
  const dispatchAiGuidePrompt = useCallback(
    (prompt: string) => {
      if (onSendPrompt) {
        onSendPrompt(prompt);
      } else {
        onInsertPrompt?.(prompt);
      }
    },
    [onInsertPrompt, onSendPrompt],
  );

  const handleOpenLogs = async (systemId: string) => {
    if (logsSystemId === systemId) {
      setLogsSystemId(null);
      return;
    }
    setLogsSystemId(systemId);
    try {
      const entries = await api.getManagedSystemLogs(systemId, 200);
      setLogs(entries);
    } catch {
      setLogs([]);
    }
  };

  if (embeddedSystem) {
    return (
      <EmbeddedAppView
        system={embeddedSystem}
        onBack={() => setEmbeddedSystemId(null)}
        onOpenNewWindow={
          primaryEnvId
            ? () => {
                void openSessionWindow({
                  environmentId: primaryEnvId,
                  botId,
                  conversationId: selectedConversationByBot[botId] ?? null,
                  surface: "workspace_app",
                });
              }
            : undefined
        }
        onSystemChanged={loadData}
        onSendToAi={(prompt, autoSend) => {
          if (autoSend && onSendPrompt) onSendPrompt(prompt);
          else if (onInsertPrompt) onInsertPrompt(prompt);
          else onSendPrompt?.(prompt);
        }}
      />
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-background text-xs"
      data-botvis-bot-systems-pane=""
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5 font-semibold text-foreground">
          <ServerIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{t("Managed Systems", "关联系统")}</span>
          <Badge variant="secondary" size="sm">
            {systems.length}
          </Badge>
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant={scopeFilter === "bot" ? "secondary" : "ghost"}
            onClick={() => setScopeFilter("bot")}
          >
            {t("This Bot", "当前 Bot")}
          </Button>
          <Button
            type="button"
            size="xs"
            variant={scopeFilter === "all" ? "secondary" : "ghost"}
            onClick={() => setScopeFilter("all")}
          >
            {t("Workspace", "全工作区")}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={busyId === "pack:export"}
            title={t("Export Bot Pack v2 (dist + repo)", "导出双交付物 Bot Pack")}
            onClick={() => void handleExportBotPack(true)}
          >
            <PackageIcon className="size-3" />
            {t("Pack", "打包")}
          </Button>
          <label
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-input bg-background px-2 text-[11px] font-medium hover:bg-accent"
            aria-label={t("Import Bot Pack v2 (.zip)", "导入 Bot Pack (.zip)")}
          >
            <UploadIcon className="size-3" />
            <span>{t("Import", "导入")}</span>
            <input
              type="file"
              accept=".zip"
              className="hidden"
              onChange={(e) => void handleSelectPackFile(e.target.files)}
            />
          </label>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title={t("Refresh", "刷新")}
            onClick={() => void loadData()}
          >
            <RefreshCwIcon className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          </Button>
          {canTriggerAiGuide ? (
            <Button
              type="button"
              size="xs"
              variant={guideOpen ? "secondary" : "outline"}
              aria-expanded={guideOpen}
              data-botvis-systems-ai-guide=""
              onClick={() => {
                setGuideOpen((open) => {
                  const next = !open;
                  if (next) setCreateOpen(false);
                  return next;
                });
              }}
            >
              <SparklesIcon className="size-3 text-primary" />
              <span>{t("AI Guide", "AI 引导")}</span>
            </Button>
          ) : null}
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={t("Add managed system", "新建/关联业务系统")}
            data-botvis-systems-add=""
            onClick={() => {
              setCreateOpen((open) => {
                const next = !open;
                if (next) setGuideOpen(false);
                return next;
              });
            }}
          >
            <PlusIcon className="size-3.5" />
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
        {errorMsg ? (
          <div className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-destructive">
            {errorMsg}
          </div>
        ) : null}
        {noticeMsg ? (
          <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-emerald-700 dark:text-emerald-300">
            {noticeMsg}
          </div>
        ) : null}

        {packPreview ? (
          <BotPackInstallConfirmCard
            preview={packPreview}
            installing={busyId === "pack:install"}
            onConfirmInstall={handleConfirmInstallPack}
            onCancel={() => {
              setPackPreview(null);
              setPackArchiveBase64(null);
            }}
          />
        ) : null}

        {dirtySystems.length > 0 ? (
          <div
            className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/8 p-2.5 text-[11px]"
            data-botvis-systems-dirty-banner=""
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-300">
                <GitBranchIcon className="size-3.5 shrink-0" />
                <span>
                  {t(
                    `${dirtySystems.length} system(s) have unreleased repo/ changes`,
                    `${dirtySystems.length} 个关联系统有未发布改动`,
                  )}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {dirtySystems.slice(0, 2).map((dirtySys) => (
                  <Button
                    key={dirtySys.id}
                    type="button"
                    size="xs"
                    variant="default"
                    disabled={busyId === `release:${dirtySys.id}`}
                    onClick={() => void handleReleaseSystem(dirtySys)}
                  >
                    <RocketIcon className="size-3" />
                    {t(`Publish ${dirtySys.name}`, `发布 ${dirtySys.name}`)}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        ) : null}

        {guideOpen && canTriggerAiGuide ? (
          <BotSystemOnboardingCard
            layout="stack"
            submitMode={onSendPrompt ? "send" : "prefill"}
            onClose={() => setGuideOpen(false)}
            onSelectManagedSystem={() => {
              setGuideOpen(false);
              dispatchAiGuidePrompt(buildManagedSystemOnboardingPrompt(t));
            }}
            onSelectOneOffScript={() => {
              setGuideOpen(false);
              dispatchAiGuidePrompt(buildOneOffScriptOnboardingPrompt(t));
            }}
          />
        ) : null}

        {createOpen ? (
          <div
            className="space-y-2 rounded-lg border border-border bg-card/70 p-3"
            data-botvis-systems-create-form=""
          >
            <div className="font-semibold text-foreground">
              {t("Create Managed System", "创建/关联业务系统")}
            </div>
            <Input
              size="sm"
              placeholder={t("System name (e.g. Sales CRM)", "系统名称（如：客户跟进 CRM）")}
              value={newName}
              onChange={(e) => {
                setNewName(e.target.value);
                if (!newSlug) {
                  const auto = e.target.value
                    .toLowerCase()
                    .replace(/[^a-z0-9]+/g, "-")
                    .replace(/^-+|-+$/g, "")
                    .slice(0, 24);
                  if (auto.length >= 2) setNewSlug(auto);
                }
              }}
            />
            <Input
              size="sm"
              placeholder={t("Slug (e.g. sales-crm)", "英文标识 slug（如：sales-crm）")}
              value={newSlug}
              onChange={(e) => setNewSlug(e.target.value)}
            />
            <Input
              size="sm"
              placeholder={t("Short description (optional)", "系统简介（可选）")}
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
            />
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                {t("App Stack Chassis", "技术底盘")}
              </label>
              <select
                value={newStack}
                onChange={(e) => {
                  setNewStack(e.target.value as ManagedSystemStack);
                  setConfirmCustomStack(false);
                }}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
              >
                <option value="botvis-golden-v1">
                  {t(
                    "Botvis Golden Stack (Hono + React/Vite + PG + /mcp, Recommended)",
                    "Botvis 黄金栈（Hono + React/Vite + 多 Schema 库 + 内置 /mcp，推荐）",
                  )}
                </option>
                <option value="custom">
                  {t("Custom Stack (Advanced)", "自定义技术栈（高级）")}
                </option>
              </select>
            </div>

            {newStack === "custom" ? (
              <label className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-amber-800 dark:text-amber-300">
                <input
                  type="checkbox"
                  checked={confirmCustomStack}
                  onChange={(e) => setConfirmCustomStack(e.target.checked)}
                />
                <span>{t(CUSTOM_STACK_WARNING_EN, CUSTOM_STACK_WARNING_ZH)}</span>
              </label>
            ) : null}

            <div className="space-y-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                {t("Cross-Bot MCP Access", "跨 Bot MCP 调用权限")}
              </label>
              <select
                value={newMcpPolicy}
                onChange={(e) => setNewMcpPolicy(e.target.value as ManagedSystemMcpAccessPolicy)}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
              >
                <option value="workspace">
                  {t("All Bots in Workspace (Default)", "工作区内所有 Bot 可调用（默认）")}
                </option>
                <option value="owner_only">{t("Only Owner Bot", "仅当前所属 Bot 可调用")}</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-[11px]">
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={newAutoStart}
                  onChange={(e) => setNewAutoStart(e.target.checked)}
                />
                <span>{t("Auto-start", "开机自启")}</span>
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={newLanExposed}
                  onChange={(e) => setNewLanExposed(e.target.checked)}
                />
                <span>{t("Expose to LAN", "允许局域网访问")}</span>
              </label>
            </div>

            {newLanExposed ? (
              <Input
                size="sm"
                type="password"
                placeholder={t("Optional LAN passcode", "局域网访问口令（可选）")}
                value={newLanPasscode}
                onChange={(e) => setNewLanPasscode(e.target.value)}
              />
            ) : null}

            <div className="flex justify-end gap-1.5 pt-1">
              <Button type="button" size="xs" variant="ghost" onClick={() => setCreateOpen(false)}>
                {t("Cancel", "取消")}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={busyId === "create"}
                onClick={() => void handleCreate()}
              >
                {busyId === "create"
                  ? t("Creating...", "创建中...")
                  : t("Create & Start", "创建并启动")}
              </Button>
            </div>
          </div>
        ) : null}

        {systems.length === 0 ? (
          <div className="space-y-3">
            <div className="rounded-lg border border-dashed border-border/80 p-4 text-center text-muted-foreground">
              <p className="font-medium text-foreground">
                {t("No managed systems yet", "暂无关联业务系统")}
              </p>
              <p className="mt-1 leading-relaxed">
                {t(
                  "Create a Golden Stack app with built-in Multi-Schema DB, /mcp tools, and embedded UI.",
                  "可通过下方 AI 引导搭建，或手动创建黄金栈业务系统（自动分配端口、独立数据库 Schema、内置 /mcp 工具与内嵌管理界面）。",
                )}
              </p>
              {!createOpen ? (
                <div className="mt-2.5 flex justify-center">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setGuideOpen(false);
                      setCreateOpen(true);
                    }}
                  >
                    <PlusIcon className="size-3" />
                    <span>{t("Create Manually", "手动创建系统")}</span>
                  </Button>
                </div>
              ) : null}
            </div>
            {canTriggerAiGuide && !createOpen && !guideOpen ? (
              <BotSystemOnboardingCard
                layout="stack"
                submitMode={onSendPrompt ? "send" : "prefill"}
                onSelectManagedSystem={() =>
                  dispatchAiGuidePrompt(buildManagedSystemOnboardingPrompt(t))
                }
                onSelectOneOffScript={() =>
                  dispatchAiGuidePrompt(buildOneOffScriptOnboardingPrompt(t))
                }
              />
            ) : null}
          </div>
        ) : (
          <div className="space-y-2">
            {systems.map((sys) => {
              const isBusy = busyId === sys.id || sys.status === "starting";
              const failure = isBusy
                ? null
                : managedAppFailure(
                    launchError?.id === sys.id && launchError.updatedAt === sys.updatedAt
                      ? { ...sys, status: "error", lastError: launchError.message }
                      : sys,
                    t,
                  );
              return (
                <div
                  key={sys.id}
                  className="space-y-2 rounded-lg border border-border/80 bg-card/60 p-2.5"
                  data-botvis-managed-system={sys.slug}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate font-semibold text-foreground">{sys.name}</span>
                        <Badge variant={sys.status === "running" ? "default" : "outline"} size="sm">
                          {sys.status}
                          {sys.reattached ? " (reattached)" : ""}
                        </Badge>
                        {sys.port ? (
                          <Badge variant="secondary" size="sm">
                            :{sys.port}
                          </Badge>
                        ) : null}
                        {sys.hasUnreleasedChanges ? (
                          <Badge
                            variant="outline"
                            size="sm"
                            className="border-amber-500/50 bg-amber-500/12 text-amber-700 dark:text-amber-300"
                            data-botvis-system-dirty-badge={sys.slug}
                          >
                            {t(
                              `Unreleased (${sys.unreleasedFileCount ?? 1})`,
                              `有未发布改动 (${sys.unreleasedFileCount ?? 1})`,
                            )}
                          </Badge>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                        <span>{sys.schemaName}</span>
                        <span>·</span>
                        <span>{sys.stack}</span>
                        <span>·</span>
                        <span className="inline-flex items-center gap-0.5">
                          <WrenchIcon className="size-3" />
                          {sys.discoveredTools.length} MCP
                        </span>
                      </div>
                    </div>
                  </div>

                  {failure ? <ManagedAppFailure failure={failure} /> : null}

                  {sys.lanExposed && sys.lanUrls.length > 0 ? (
                    <div className="rounded border border-border/60 bg-muted/30 px-2 py-1 text-[11px]">
                      <div className="flex items-center gap-1 font-medium text-foreground">
                        <GlobeIcon className="size-3 text-primary" />
                        <span>
                          {t("LAN URL", "局域网访问地址")}
                          {sys.lanPasscodeEnabled
                            ? t(" (Passcode protected)", "（已启用口令保护）")
                            : ""}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">
                        {sys.lanUrls[0]}
                      </div>
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-1">
                    {sys.embeddable ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="default"
                        disabled={sys.status !== "running"}
                        onClick={() => setEmbeddedSystemId(sys.id)}
                      >
                        <AppWindowIcon className="size-3" />
                        {t("Open UI", "打开内嵌界面")}
                      </Button>
                    ) : null}

                    {sys.status === "running" ? (
                      <>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={isBusy}
                          onClick={() => void handleAction(sys.id, "restart")}
                        >
                          <RotateCcwIcon className="size-3" />
                          {t("Restart", "重启")}
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={isBusy}
                          onClick={() => void handleAction(sys.id, "stop")}
                        >
                          <SquareIcon className="size-3" />
                          {t("Stop", "停止")}
                        </Button>
                      </>
                    ) : (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={isBusy}
                        onClick={() => void handleAction(sys.id, "start")}
                      >
                        <PlayIcon className="size-3" />
                        {t("Start", "启动")}
                      </Button>
                    )}

                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => void handleOpenLogs(sys.id)}
                    >
                      <ScrollTextIcon className="size-3" />
                      {t("Logs", "日志")}
                    </Button>

                    {reportableSystemIds[sys.id] &&
                    (sys.status === "error" ||
                      sys.status === "unhealthy" ||
                      Boolean(sys.lastError)) ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-botvis-system-report-error={sys.slug}
                        onClick={() => openBotvisAppDiagnosticModal({ systemId: sys.id })}
                      >
                        <AlertTriangleIcon className="size-3 text-amber-500" />
                        {t("Report to Developer", "上报给开发者")}
                      </Button>
                    ) : null}

                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={isBusy}
                      onClick={() => void handleToggleLan(sys)}
                    >
                      <GlobeIcon className="size-3" />
                      {sys.lanExposed ? t("LAN On", "局域网开") : t("LAN Off", "局域网关")}
                    </Button>

                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={busyId === `backup:${sys.slug}`}
                      onClick={() => void handleBackupSchema(sys.slug)}
                    >
                      <DatabaseBackupIcon className="size-3" />
                      {t("Backup", "备份库")}
                    </Button>

                    {sys.hasUnreleasedChanges ? (
                      <>
                        <Button
                          type="button"
                          size="xs"
                          variant="default"
                          disabled={busyId === `release:${sys.id}`}
                          onClick={() => void handleReleaseSystem(sys)}
                        >
                          <RocketIcon className="size-3" />
                          {busyId === `release:${sys.id}`
                            ? t("Publishing...", "发布中...")
                            : t("Test & Release", "测试并发布新版")}
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busyId === `diff:${sys.id}`}
                          onClick={() => void handleToggleDiff(sys.id)}
                        >
                          <FileDiffIcon className="size-3" />
                          {t("Diff", "查看改动")}
                        </Button>
                        {confirmRevertSystemId === sys.id ? (
                          <>
                            <Button
                              type="button"
                              size="xs"
                              variant="destructive"
                              disabled={busyId === `revert:${sys.id}`}
                              onClick={() => void handleRevertRepo(sys)}
                            >
                              {t("Confirm Revert", "确认撤销")}
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() => setConfirmRevertSystemId(null)}
                            >
                              {t("Cancel", "取消")}
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={busyId === `revert:${sys.id}`}
                            onClick={() => setConfirmRevertSystemId(sys.id)}
                          >
                            <RotateCcwIcon className="size-3" />
                            {t("Revert", "撤销修改")}
                          </Button>
                        )}
                      </>
                    ) : sys.activeReleaseId ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={
                          busyId === `rollback:${sys.id}` || busyId === `releases:${sys.id}`
                        }
                        title={t(
                          "View release history & 1-click full rollback (Code + Release + Schema)",
                          "查看历史版本并一键完整回滚（代码 + 产物 + Schema）",
                        )}
                        onClick={() => void handleToggleReleases(sys)}
                      >
                        <HistoryIcon className="size-3" />
                        {t("Rollback", "版本回滚")}
                      </Button>
                    ) : null}

                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={busyId === `export:${sys.id}`}
                      title={t(
                        "Export zero-lock-in standalone deployment package (ZIP)",
                        "导出独立部署包（零 Botvis 锁定）",
                      )}
                      data-botvis-export-standalone-btn={sys.slug}
                      onClick={() => void handleExportStandalone(sys)}
                    >
                      <DownloadIcon className="size-3" />
                      {busyId === `export:${sys.id}`
                        ? t("Exporting...", "导出中...")
                        : t("Export Standalone", "导出独立部署包")}
                    </Button>

                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      title={t("Delete system", "删除关联系统")}
                      disabled={isBusy}
                      onClick={() => void handleAction(sys.id, "delete")}
                    >
                      <Trash2Icon className="size-3 text-destructive" />
                    </Button>
                  </div>

                  {pendingUpgradeBySystem[sys.id] ? (
                    <BotSystemUpgradeDecisionCard
                      session={pendingUpgradeBySystem[sys.id]!}
                      busy={busyId === `upgrade:${pendingUpgradeBySystem[sys.id]!.id}`}
                      onResolve={(input) =>
                        handleResolveUpgrade(sys, pendingUpgradeBySystem[sys.id]!.id, input)
                      }
                    />
                  ) : null}

                  {openReleasesSystemId === sys.id ? (
                    <div
                      className="space-y-1 rounded border border-border/70 bg-muted/30 p-2 text-[11px]"
                      data-botvis-release-history={sys.slug}
                    >
                      <div className="font-medium text-foreground">
                        {t(
                          "Release History (1-click rollback restores Code + Release + Schema backup)",
                          "历史发布版本（一键回滚同步回退 Git 代码 + 发布槽 + 升级前 Schema 备份）",
                        )}
                      </div>
                      {(releasesBySystem[sys.id] ?? []).map((rel) => {
                        const isActive = rel.releaseId === sys.activeReleaseId;
                        return (
                          <div
                            key={rel.releaseId}
                            className="flex flex-wrap items-center justify-between gap-1.5 rounded border border-border/60 bg-background/80 px-2 py-1"
                          >
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="font-mono text-[10px] text-foreground">
                                {rel.releaseId}
                              </span>
                              {rel.upstreamVersion ? (
                                <Badge variant="outline" size="sm">
                                  v{rel.upstreamVersion}
                                </Badge>
                              ) : null}
                              {isActive ? (
                                <Badge variant="default" size="sm">
                                  {t("Active", "当前运行")}
                                </Badge>
                              ) : null}
                            </div>
                            {!isActive ? (
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                disabled={busyId === `rollback:${sys.id}`}
                                onClick={() => void handleRollbackRelease(sys, rel.releaseId)}
                              >
                                <HistoryIcon className="size-3" />
                                {t("Rollback Here", "一键回滚此版本")}
                              </Button>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}

                  {diffSystemId === sys.id && diffDetail ? (
                    <pre className="max-h-44 overflow-auto rounded border border-amber-500/30 bg-muted/40 p-2 font-mono text-[10px] leading-relaxed text-foreground">
                      {diffDetail.diffText ||
                        diffDetail.statText ||
                        t("No diff available.", "暂无差异内容。")}
                    </pre>
                  ) : null}

                  {logsSystemId === sys.id ? (
                    <pre className="max-h-36 overflow-auto rounded border border-border/60 bg-muted/40 p-2 font-mono text-[10px] leading-relaxed text-foreground">
                      {logs.length > 0
                        ? logs.map((l) => l.line).join("\n")
                        : t("No logs yet.", "暂无日志输出。")}
                    </pre>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        {dbStatus ? (
          <div className="space-y-1.5 rounded-lg border border-border/70 bg-muted/20 p-2.5 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-foreground">
                {t("Shared Business DB", "共享业务数据库")} ({dbStatus.driver})
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busyId === "backup:full"}
                onClick={() => void handleBackupSchema()}
              >
                <DatabaseBackupIcon className="size-3" />
                {t("Backup All", "全库备份")}
              </Button>
            </div>
            <div className="text-muted-foreground">
              {t(
                `${dbStatus.schemas.length} isolated schema(s) · ${dbStatus.recentBackups.length} backup(s)`,
                `${dbStatus.schemas.length} 个独立隔离 Schema · ${dbStatus.recentBackups.length} 份归档备份`,
              )}
            </div>
            {dbStatus.recentBackups.length > 0 ? (
              <div
                className="mt-1.5 space-y-1 border-t border-border/60 pt-1.5"
                data-botvis-business-db-backups=""
              >
                {dbStatus.recentBackups.slice(0, 8).map((backup) => {
                  const isRestoring = busyId === `restore:${backup.id}`;
                  const isConfirming = confirmRestoreBackupId === backup.id;
                  const sizeKb = Math.max(1, Math.round(backup.byteSize / 1024));
                  return (
                    <div
                      key={backup.id}
                      className="flex flex-wrap items-center justify-between gap-1.5 rounded border border-border/60 bg-background/70 px-2 py-1"
                      data-botvis-db-backup-row={backup.id}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge variant="outline" size="sm">
                            {backup.scope === "full"
                              ? t("Full DB", "全库")
                              : (backup.schemaName ?? backup.slug ?? "schema")}
                          </Badge>
                          <span className="truncate font-mono text-[10px] text-foreground">
                            {backup.fileName}
                          </span>
                        </div>
                        <div className="text-[10px] text-muted-foreground">
                          {sizeKb} KB · {backup.createdAt.slice(0, 19).replace("T", " ")}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {isConfirming ? (
                          <>
                            <Button
                              type="button"
                              size="xs"
                              variant="destructive"
                              disabled={isRestoring}
                              onClick={() => void handleRestoreBackup(backup)}
                            >
                              {isRestoring
                                ? t("Restoring...", "恢复中...")
                                : t("Confirm Restore", "确认恢复")}
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={isRestoring}
                              onClick={() => setConfirmRestoreBackupId(null)}
                            >
                              {t("Cancel", "取消")}
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={isRestoring}
                            onClick={() => setConfirmRestoreBackupId(backup.id)}
                          >
                            <HistoryIcon className="size-3" />
                            {t("Restore", "恢复")}
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
