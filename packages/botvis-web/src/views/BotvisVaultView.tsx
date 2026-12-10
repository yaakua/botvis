import { useCallback, useState } from "react";
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  Edit3Icon,
  FolderLockIcon,
  HardDriveIcon,
  KeyRoundIcon,
  LockIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import type {
  ExternalDataDirStatus,
  MigrationAssetBundle,
  MigrationImportReport,
  ProjectInstance,
  SecretAccessLog,
  SecretKind,
  SecretMetadata,
  SecretScope,
  VaultImportFormat,
  VaultImportPreview,
  VaultImportResult,
  VaultImportStrategy,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { CopySweepFlash, MorphingIcon } from "~/components/ui/motion";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";

import type { BotRosterItem } from "../api.ts";
import { BotvisProjectPicker } from "../components/BotvisProjectPicker.tsx";
import { BotvisShell } from "../components/BotvisShell.tsx";
import {
  bumpBotvisEventVersion,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { BOTVIS_V02_LABELS, useBotvisText } from "../i18n.ts";
import { formatShortTimestamp, parseCsvTokens } from "../sorting.ts";

const SECRET_KINDS: ReadonlyArray<SecretKind> = [
  "api_key",
  "token",
  "password",
  "ssh_key",
  "env_bundle",
  "other",
];

function triggerJsonDownload(filename: string, data: unknown) {
  if (typeof window === "undefined" || typeof Blob === "undefined") return;
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function BotvisVaultContent({ embedded = true }: { readonly embedded?: boolean }) {
  const api = useBotvisApi();
  const t = useBotvisText();

  const [secrets, setSecrets] = useState<SecretMetadata[]>([]);
  const [accessLogs, setAccessLogs] = useState<SecretAccessLog[]>([]);
  const [dataDirStatus, setDataDirStatus] = useState<ExternalDataDirStatus | null>(null);
  const [bots, setBots] = useState<BotRosterItem[]>([]);
  const [projects, setProjects] = useState<ProjectInstance[]>([]);

  const [scopeFilter, setScopeFilter] = useState<SecretScope | "">("");
  const [logSecretFilter, setLogSecretFilter] = useState<string>("");
  const [copiedRef, setCopiedRef] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Secret create/edit dialog state
  const [secretDialogOpen, setSecretDialogOpen] = useState(false);
  const [editingSecret, setEditingSecret] = useState<SecretMetadata | null>(null);
  const [secretKey, setSecretKey] = useState("");
  const [secretLabel, setSecretLabel] = useState("");
  const [secretValue, setSecretValue] = useState("");
  const [secretKind, setSecretKind] = useState<SecretKind>("api_key");
  const [secretScope, setSecretScope] = useState<SecretScope>("global");
  const [secretBotId, setSecretBotId] = useState("");
  const [secretProjectId, setSecretProjectId] = useState("");
  const [allowedBotIds, setAllowedBotIds] = useState<string[]>([]);
  const [allowedSkillIdsCsv, setAllowedSkillIdsCsv] = useState("");
  const [requireApproval, setRequireApproval] = useState(false);

  // Encrypted Vault Export dialog state
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportPassphrase, setExportPassphrase] = useState("");
  const [exportPassphraseConfirm, setExportPassphraseConfirm] = useState("");
  const [exportSuccessInfo, setExportSuccessInfo] = useState<string | null>(null);

  // Vault Import dialog state
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importFormat, setImportFormat] = useState<VaultImportFormat>("botvis_vault");
  const [importPayload, setImportPayload] = useState("");
  const [importPassphrase, setImportPassphrase] = useState("");
  const [importStrategy, setImportStrategy] = useState<VaultImportStrategy>("skip");
  const [importPreview, setImportPreview] = useState<VaultImportPreview | null>(null);
  const [importResult, setImportResult] = useState<VaultImportResult | null>(null);

  // Asset Migration import state
  const [showMigrationImport, setShowMigrationImport] = useState(false);
  const [migrationJson, setMigrationJson] = useState("");
  const [migrationReport, setMigrationReport] = useState<MigrationImportReport | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [secretList, logs, dataDir, botList, projectList] = await Promise.all([
        api.listSecrets({ scope: scopeFilter || undefined }).catch(() => [] as SecretMetadata[]),
        api
          .listSecretAccessLogs(logSecretFilter || undefined, 50)
          .catch(() => [] as SecretAccessLog[]),
        api.getSystemDataDir().catch(() => null),
        api.listBots().catch(() => [] as BotRosterItem[]),
        api.searchProjects().catch(() => [] as ProjectInstance[]),
      ]);
      setSecrets(secretList);
      setAccessLogs(logs);
      setDataDirStatus(dataDir);
      setBots(botList);
      setProjects(projectList);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to load Secret Vault", "加载密钥库失败"),
      );
    } finally {
      setLoading(false);
    }
  }, [api, logSecretFilter, scopeFilter, t]);

  useBotvisRefreshEffect(loadAll);

  const openCreateSecret = () => {
    setEditingSecret(null);
    setSecretKey("");
    setSecretLabel("");
    setSecretValue("");
    setSecretKind("api_key");
    setSecretScope("global");
    setSecretBotId("");
    setSecretProjectId("");
    setAllowedBotIds([]);
    setAllowedSkillIdsCsv("");
    setRequireApproval(false);
    setSecretDialogOpen(true);
  };

  const openEditSecret = (secret: SecretMetadata) => {
    setEditingSecret(secret);
    setSecretKey(secret.key);
    setSecretLabel(secret.label);
    setSecretValue("");
    setSecretKind(secret.kind);
    setSecretScope(secret.scope);
    setSecretBotId(secret.botId ?? "");
    setSecretProjectId(secret.projectId ?? "");
    setAllowedBotIds([...secret.allowedBotIds]);
    setAllowedSkillIdsCsv(secret.allowedSkillIds.join(", "));
    setRequireApproval(secret.requireApproval);
    setSecretDialogOpen(true);
  };

  const handleSaveSecret = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editingSecret && (!secretKey.trim() || !secretValue)) {
      setError(t("Secret key and value are required.", "密钥键名和值均为必填项。"));
      return;
    }
    setBusyKey("save-secret");
    setError(null);
    try {
      const allowedSkillIds = parseCsvTokens(allowedSkillIdsCsv);
      if (editingSecret) {
        await api.updateSecret(editingSecret.id, {
          label: secretLabel.trim() || undefined,
          ...(secretValue ? { value: secretValue } : {}),
          kind: secretKind,
          scope: secretScope,
          botId: secretScope === "bot" ? secretBotId || null : null,
          projectId: secretScope === "project" ? secretProjectId || null : null,
          allowedBotIds,
          allowedSkillIds,
          requireApproval,
        });
      } else {
        await api.createSecret({
          key: secretKey.trim(),
          label: secretLabel.trim() || secretKey.trim(),
          value: secretValue,
          kind: secretKind,
          scope: secretScope,
          botId: secretScope === "bot" ? secretBotId || null : null,
          projectId: secretScope === "project" ? secretProjectId || null : null,
          allowedBotIds,
          allowedSkillIds,
          requireApproval,
        });
      }
      setSecretValue("");
      setSecretDialogOpen(false);
      bumpBotvisEventVersion();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to save secret", "保存密钥失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteSecret = async (secretId: string) => {
    setBusyKey(`delete:${secretId}`);
    setError(null);
    try {
      await api.deleteSecret(secretId);
      bumpBotvisEventVersion();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to delete secret", "删除密钥失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCopySecretRef = (secretRef: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(secretRef);
    }
    setCopiedRef(secretRef);
  };

  const handleExportVault = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!exportPassphrase || exportPassphrase.length < 6) {
      setError(
        t(
          "Please enter a migration passphrase with at least 6 characters.",
          "请输入至少 6 位迁移口令。",
        ),
      );
      return;
    }
    if (exportPassphrase !== exportPassphraseConfirm) {
      setError(t("Passphrases do not match.", "两次输入的口令不一致。"));
      return;
    }
    setBusyKey("export-vault");
    setError(null);
    try {
      const exported = await api.exportSecretsVault(exportPassphrase);
      triggerJsonDownload(
        exported.filename || "botvis-secrets.botvis-vault.enc",
        exported.envelope,
      );
      setExportSuccessInfo(
        t(
          `Exported ${exported.envelope.secretCount} encrypted secret(s) to ${exported.filename}.`,
          `已将 ${exported.envelope.secretCount} 条密钥口令加密导出至 ${exported.filename}。`,
        ),
      );
      setExportPassphrase("");
      setExportPassphraseConfirm("");
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to export vault", "加密导出失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handlePreviewVaultImport = async () => {
    if (!importPayload.trim()) return;
    setBusyKey("preview-import");
    setError(null);
    setImportResult(null);
    try {
      const preview = await api.previewSecretsImport({
        format: importFormat,
        payload: importPayload,
        passphrase: importFormat === "botvis_vault" ? importPassphrase : undefined,
        strategy: importStrategy,
      });
      setImportPreview(preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to preview import", "导入预览失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleApplyVaultImport = async () => {
    if (!importPayload.trim()) return;
    setBusyKey("apply-import");
    setError(null);
    try {
      const result = await api.importSecretsVault({
        format: importFormat,
        payload: importPayload,
        passphrase: importFormat === "botvis_vault" ? importPassphrase : undefined,
        strategy: importStrategy,
      });
      setImportResult(result);
      setImportPreview(null);
      setImportPassphrase("");
      bumpBotvisEventVersion();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to import vault", "导入密钥失败"));
    } finally {
      setBusyKey(null);
    }
  };

  const handleExportMigrationBundle = async () => {
    setBusyKey("export-migration");
    setError(null);
    try {
      const res = await api.exportMigrationBundle();
      triggerJsonDownload(res.filename || "botvis-migration-bundle.json", res.bundle);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to export asset bundle", "导出资产包失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleImportMigrationBundle = async () => {
    if (!migrationJson.trim()) return;
    setBusyKey("import-migration");
    setError(null);
    try {
      const parsed = JSON.parse(migrationJson) as MigrationAssetBundle;
      const report = await api.importMigrationBundle(parsed, true);
      setMigrationReport(report);
      bumpBotvisEventVersion();
      await loadAll();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to import asset bundle", "导入资产包失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const readFileIntoSetter = (
    event: React.ChangeEvent<HTMLInputElement>,
    setter: (content: string) => void,
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;
    void file.text().then((text) => setter(text));
  };

  const toggleAllowedBot = (botId: string) => {
    setAllowedBotIds((prev) =>
      prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId],
    );
  };

  const headerActions = (
    <div className="flex items-center gap-1.5">
      <Button size="xs" onClick={openCreateSecret}>
        <PlusIcon className="size-3.5" />
        {t("Add Secret", "新增密钥")}
      </Button>
      <Button
        size="xs"
        variant="outline"
        onClick={() => {
          setExportSuccessInfo(null);
          setExportModalOpen(true);
        }}
      >
        <DownloadIcon className="size-3.5" />
        {t("Export .enc", "加密导出")}
      </Button>
      <Button
        size="xs"
        variant="outline"
        onClick={() => {
          setImportPreview(null);
          setImportResult(null);
          setImportModalOpen(true);
        }}
      >
        <UploadIcon className="size-3.5" />
        {t("Import Secrets", "导入密钥")}
      </Button>
      <Button size="xs" variant="ghost" disabled={loading} onClick={() => void loadAll()}>
        <RefreshCwIcon className="size-3.5" />
        {t("Refresh", "刷新")}
      </Button>
    </div>
  );

  const body = (
    <>
      {embedded ? (
        <div className="mx-auto mb-3.5 flex max-w-7xl flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              {t(BOTVIS_V02_LABELS.vault.title[0], BOTVIS_V02_LABELS.vault.title[1])}
            </h2>
            <p className="text-xs text-muted-foreground">
              {t(
                "Manage encrypted secrets, external data directory, and migration bundles.",
                "管理加密密钥引用、外部数据目录与加密迁移导出导入。",
              )}
            </p>
          </div>
          {headerActions}
        </div>
      ) : null}
      <div className="mx-auto flex max-w-7xl flex-col gap-4 text-xs">
        {error ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-destructive-foreground">
            {error}
          </div>
        ) : null}

        {/* External Data Directory & Asset Migration Panel */}
        <section className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_24rem]">
          <div className="space-y-3 rounded-xl border border-border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <HardDriveIcon className="size-4 text-muted-foreground" />
                <h2 className="text-sm font-semibold text-foreground">
                  {t("External Data Directory", "外部独立数据目录")}
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {dataDirStatus?.upgradeSafe ? (
                  <Badge size="sm" variant="success">
                    <ShieldCheckIcon className="size-3" />
                    {t(
                      BOTVIS_V02_LABELS.vault.upgradeSafe[0],
                      BOTVIS_V02_LABELS.vault.upgradeSafe[1],
                    )}
                  </Badge>
                ) : null}
                {dataDirStatus ? (
                  <Badge size="sm" variant="outline">
                    {t("source:", "来源:")} {dataDirStatus.source} · schema v
                    {dataDirStatus.schemaVersion}
                  </Badge>
                ) : null}
              </div>
            </div>

            {dataDirStatus ? (
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="rounded-lg border border-border bg-background p-2.5">
                  <div className="text-[11px] text-muted-foreground">
                    {t("Root Data Directory", "数据根目录")}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-foreground">
                    {dataDirStatus.dataDir}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-background p-2.5">
                  <div className="text-[11px] text-muted-foreground">
                    {t("Encrypted Vault File (0600)", "加密保险箱文件 (0600)")}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-foreground">
                    {dataDirStatus.vaultFilePath}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-background p-2.5">
                  <div className="text-[11px] text-muted-foreground">
                    {t("Readable Knowledge Assets", "可读知识资产目录 (Bots / Memories / Skills)")}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-foreground">
                    {dataDirStatus.assetsDir}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-background p-2.5">
                  <div className="text-[11px] text-muted-foreground">
                    {t("Pre-Upgrade Snapshots", "升级前自动快照目录")}
                  </div>
                  <div className="mt-0.5 flex items-center justify-between gap-2 font-mono text-foreground">
                    <span className="truncate">{dataDirStatus.backupsDir}</span>
                    <Badge size="sm" variant="secondary">
                      {t(
                        `${dataDirStatus.backupCount} backups`,
                        `${dataDirStatus.backupCount} 份快照`,
                      )}
                    </Badge>
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-muted-foreground">
                {t(
                  "External data directory status is unavailable while the control plane is offline.",
                  "控制平面离线时无法读取外部数据目录状态。",
                )}
              </p>
            )}
          </div>

          <div className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5">
                <FolderLockIcon className="size-4 text-muted-foreground" />
                <h2 className="text-sm font-semibold text-foreground">
                  {t("Asset Bundle Migration", "资产包跨设备迁移")}
                </h2>
              </div>
              <p className="text-muted-foreground">
                {t(
                  "Export or import Bots, layered memories, skills, schedules, and project registry. Plaintext secrets are never included; only secret:// references are carried.",
                  "导出或导入 Bot、分层记忆、Skills、定时任务与项目注册表。绝不包含明文密钥，仅保留 secret:// 引用句柄。",
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="xs"
                disabled={busyKey !== null}
                onClick={() => void handleExportMigrationBundle()}
              >
                <DownloadIcon className="size-3.5" />
                {busyKey === "export-migration"
                  ? t("Exporting...", "导出中...")
                  : t("Export Asset Bundle", "导出资产迁移包")}
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() => setShowMigrationImport((prev) => !prev)}
              >
                <UploadIcon className="size-3.5" />
                {t("Import Asset Bundle", "导入资产迁移包")}
              </Button>
            </div>
          </div>
        </section>

        {/* Collapsible Asset Migration Import Panel */}
        {showMigrationImport ? (
          <section className="space-y-3 rounded-xl border border-border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-foreground">
                {t("Import Asset Migration Bundle (botvis-migration-v1)", "导入资产迁移包")}
              </span>
              <input
                type="file"
                accept=".json"
                onChange={(e) => readFileIntoSetter(e, setMigrationJson)}
                className="text-xs text-muted-foreground"
              />
            </div>
            <Textarea
              rows={4}
              value={migrationJson}
              onChange={(e) => setMigrationJson(e.target.value)}
              placeholder='{"format": "botvis-migration-v1", ...}'
            />
            <div className="flex justify-end gap-1.5">
              <Button size="xs" variant="ghost" onClick={() => setShowMigrationImport(false)}>
                {t("Close", "收起")}
              </Button>
              <Button
                size="xs"
                disabled={busyKey !== null || !migrationJson.trim()}
                onClick={() => void handleImportMigrationBundle()}
              >
                {busyKey === "import-migration"
                  ? t("Importing...", "导入中...")
                  : t("Apply Asset Import", "执行导入")}
              </Button>
            </div>

            {migrationReport ? (
              <div className="space-y-1.5 rounded-lg border border-success/30 bg-success/8 p-3">
                <div className="font-semibold text-foreground">
                  {t("Asset Import Complete", "资产导入完成")} (
                  {formatShortTimestamp(migrationReport.importedAt)})
                </div>
                <div className="text-muted-foreground">
                  Bots: {migrationReport.botsImported} · Skills: {migrationReport.skillsImported} ·
                  Memories: {migrationReport.memoriesImported} · Schedules:{" "}
                  {migrationReport.schedulesImported} · Projects: {migrationReport.projectsImported}
                </div>
                {migrationReport.missingProjects.length > 0 ? (
                  <div className="text-warning-foreground">
                    {t("Missing project paths:", "本机缺失的项目路径:")}{" "}
                    {migrationReport.missingProjects.join(", ")}
                  </div>
                ) : null}
                {migrationReport.missingSecretRefs.length > 0 ? (
                  <div className="text-destructive-foreground">
                    {t(
                      "Missing secret references (import .botvis-vault.enc or add below):",
                      "缺失的密钥引用（请导入 .botvis-vault.enc 或在下方补充）:",
                    )}{" "}
                    {migrationReport.missingSecretRefs.join(", ")}
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}

        {/* Secret Vault List */}
        <section className="space-y-3 rounded-xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KeyRoundIcon className="size-4 text-muted-foreground" />
              <h2 className="text-sm font-semibold text-foreground">
                {t(`Encrypted Secrets (${secrets.length})`, `加密密钥列表（${secrets.length}）`)}
              </h2>
              <Badge size="sm" variant="outline">
                AES-256-GCM
              </Badge>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(["", "global", "bot", "project"] as const).map((scope) => (
                <Button
                  key={scope || "all"}
                  size="xs"
                  variant={scopeFilter === scope ? "secondary" : "ghost"}
                  onClick={() => setScopeFilter(scope)}
                >
                  {scope === "" ? t("All Scopes", "全部范围") : scope}
                </Button>
              ))}
            </div>
          </div>

          <p className="text-muted-foreground">
            {t(
              "Saved plaintext values are never displayed again. Copy the secret:// reference chip into Skills, Bot config, or runtime parameters for ephemeral just-in-time decryption.",
              "已保存的密钥明文绝不再明文回显。请复制 secret:// 引用芯片到 Skill 或参数槽中，执行时按权限边界临时解密注入并自动脱敏。",
            )}
          </p>

          {secrets.length === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-lg border border-border bg-background py-10 text-center text-muted-foreground">
              <LockIcon className="size-5" />
              <p>
                {t(
                  "No secrets stored in the vault yet. Add a secret or import from .botvis-vault.enc / .env.",
                  "密钥库暂无条目。点击“新增密钥”或从 .botvis-vault.enc / .env 安全导入。",
                )}
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {secrets.map((secret) => {
                const isCopied = copiedRef === secret.secretRef;
                return (
                  <div
                    key={secret.id}
                    className="group flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border bg-background p-3 transition-[border-color,background-color] duration-200 hover:border-border/90"
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold text-foreground">
                          {secret.label}
                        </span>
                        <Badge size="sm" variant="info">
                          {secret.scope}
                        </Badge>
                        <Badge size="sm" variant="secondary">
                          {secret.kind}
                        </Badge>
                        {secret.requireApproval ? (
                          <Badge size="sm" variant="warning">
                            <ShieldAlertIcon className="size-3" />
                            {t("Approval Required", "需审批")}
                          </Badge>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <code className="relative overflow-hidden rounded-md border border-border bg-card px-2 py-0.5 font-mono text-[11px] text-foreground">
                          <CopySweepFlash active={isCopied} />
                          {secret.secretRef}
                        </code>
                        <Button
                          size="xs"
                          variant={isCopied ? "default" : "outline"}
                          className={
                            isCopied
                              ? "border-foreground bg-foreground text-background shadow-xs hover:bg-foreground/90"
                              : undefined
                          }
                          onClick={() => handleCopySecretRef(secret.secretRef)}
                        >
                          <MorphingIcon
                            active={isCopied}
                            idle={<CopyIcon className="size-3" />}
                            activeIcon={<CheckIcon className="size-3" />}
                          />
                          <span key={isCopied ? "copied" : "copy"} className="motion-blur-pop">
                            {isCopied ? t("Copied", "已复制") : t("Copy Ref", "复制引用")}
                          </span>
                        </Button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                        <span>
                          {t("Allowed Bots:", "允许 Bot:")}{" "}
                          {secret.allowedBotIds.length > 0
                            ? secret.allowedBotIds
                                .map((id) => bots.find((b) => b.id === id)?.name ?? id)
                                .join(", ")
                            : t("Default by scope", "按范围默认")}
                        </span>
                        {secret.allowedSkillIds.length > 0 ? (
                          <span>
                            · {t("Allowed Skills:", "允许 Skill:")}{" "}
                            {secret.allowedSkillIds.join(", ")}
                          </span>
                        ) : null}
                        <span>
                          · {t("Last used:", "最近使用:")}{" "}
                          {secret.lastUsedAt
                            ? formatShortTimestamp(secret.lastUsedAt)
                            : t("Never", "从未")}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 transition-[opacity,transform] duration-200 ease-(--ease-out-expo) sm:opacity-80 sm:group-hover:translate-x-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          setLogSecretFilter((prev) => (prev === secret.id ? "" : secret.id))
                        }
                      >
                        {logSecretFilter === secret.id
                          ? t("Show All Logs", "查看全部日志")
                          : t("Logs", "日志")}
                      </Button>
                      <Button size="xs" variant="ghost" onClick={() => openEditSecret(secret)}>
                        <Edit3Icon className="size-3" />
                        {t("Edit", "编辑")}
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost-destructive"
                        disabled={busyKey !== null}
                        onClick={() => void handleDeleteSecret(secret.id)}
                      >
                        <Trash2Icon className="size-3" />
                        {t("Delete", "删除")}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Secret Access Audit Logs */}
        <section className="space-y-3 rounded-xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-foreground">
              {t(
                `Secret Access Audit Logs (${accessLogs.length})`,
                `密钥访问审计日志（${accessLogs.length}）`,
              )}
            </h2>
            {logSecretFilter ? (
              <Button size="xs" variant="ghost" onClick={() => setLogSecretFilter("")}>
                {t("Clear secret filter", "清除密钥筛选")}
              </Button>
            ) : null}
          </div>

          {accessLogs.length === 0 ? (
            <div className="py-8 text-center text-muted-foreground">
              {t("No secret access events logged yet.", "暂无密钥访问审计记录。")}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-[11px] text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">{t("Time", "时间")}</th>
                    <th className="py-2 pr-3 font-medium">{t("Secret Key", "密钥键名")}</th>
                    <th className="py-2 pr-3 font-medium">{t("Action", "动作")}</th>
                    <th className="py-2 pr-3 font-medium">{t("Actor / Bot", "操作者 / Bot")}</th>
                    <th className="py-2 pr-3 font-medium">{t("Result", "结果")}</th>
                    <th className="py-2 font-medium">{t("Reason", "说明")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {accessLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="whitespace-nowrap py-2 pr-3 tabular-nums text-[11px] text-muted-foreground">
                        {formatShortTimestamp(log.createdAt)}
                      </td>
                      <td className="py-2 pr-3 font-mono text-[11px] text-foreground">
                        {log.secretKey}
                      </td>
                      <td className="py-2 pr-3 font-mono text-[11px] text-foreground">
                        {log.action}
                      </td>
                      <td className="py-2 pr-3 text-[11px] text-muted-foreground">
                        {log.actor}
                        {log.botId ? ` / ${log.botId}` : ""}
                      </td>
                      <td className="py-2 pr-3">
                        <Badge size="sm" variant={log.allowed ? "success" : "error"}>
                          {log.allowed ? t("Allowed", "允许") : t("Denied", "拒绝")}
                        </Badge>
                      </td>
                      <td className="py-2 text-[11px] text-muted-foreground">
                        {log.reason ?? "-"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Add / Edit Secret Dialog */}
      <Dialog open={secretDialogOpen} onOpenChange={setSecretDialogOpen}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editingSecret ? t("Edit Secret", "编辑密钥") : t("Add Secret to Vault", "新增密钥")}
            </DialogTitle>
            <DialogDescription>
              {t(
                "Values are encrypted at rest with AES-256-GCM and never shown in plaintext after saving.",
                "密钥值将通过 AES-256-GCM 独立加密保存，保存后绝不再显示明文。",
              )}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={(e) => void handleSaveSecret(e)}>
            <DialogPanel className="max-h-[68vh] space-y-3 overflow-y-auto text-xs">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="font-medium text-foreground">
                    {t("Logical Key", "逻辑键名")}
                  </span>
                  <Input
                    size="sm"
                    font="mono"
                    required
                    disabled={editingSecret !== null}
                    value={secretKey}
                    onChange={(e) => setSecretKey(e.target.value)}
                    placeholder="cloudflare/api-token"
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-medium text-foreground">{t("Label", "显示名称")}</span>
                  <Input
                    size="sm"
                    value={secretLabel}
                    onChange={(e) => setSecretLabel(e.target.value)}
                    placeholder="Cloudflare API Token"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="font-medium text-foreground">
                  {editingSecret
                    ? t(
                        "New Secret Value (leave blank to keep existing)",
                        "新密钥值（留空则保持不变）",
                      )
                    : t("Secret Value", "密钥明文值")}
                </span>
                <Input
                  size="sm"
                  type="password"
                  autoComplete="off"
                  required={editingSecret === null}
                  value={secretValue}
                  onChange={(e) => setSecretValue(e.target.value)}
                  placeholder={editingSecret ? "••••••••" : t("Paste secret value", "输入密钥值")}
                />
              </label>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="font-medium text-foreground">{t("Kind", "类型")}</span>
                  <select
                    className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
                    value={secretKind}
                    onChange={(e) => setSecretKind(e.target.value as SecretKind)}
                  >
                    {SECRET_KINDS.map((kind) => (
                      <option key={kind} value={kind}>
                        {kind}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="font-medium text-foreground">{t("Scope", "作用域")}</span>
                  <select
                    className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
                    value={secretScope}
                    onChange={(e) => setSecretScope(e.target.value as SecretScope)}
                  >
                    <option value="global">global</option>
                    <option value="bot">bot</option>
                    <option value="project">project</option>
                  </select>
                </label>
              </div>

              {secretScope === "bot" ? (
                <label className="block space-y-1">
                  <span className="font-medium text-foreground">{t("Owner Bot", "所属 Bot")}</span>
                  <select
                    className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
                    value={secretBotId}
                    onChange={(e) => setSecretBotId(e.target.value)}
                  >
                    <option value="">{t("Select a Bot", "选择 Bot")}</option>
                    {bots.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              {secretScope === "project" ? (
                <div className="space-y-1">
                  <span className="font-medium text-foreground">
                    {t("Owner Project", "所属项目")}
                  </span>
                  <BotvisProjectPicker
                    projects={projects}
                    mode="single"
                    compact
                    suggestionsPlacement="inline"
                    selectedIds={secretProjectId ? [secretProjectId] : []}
                    onChange={(ids) => setSecretProjectId(ids[0] ?? "")}
                    ariaLabel={t("Owner Project", "所属项目")}
                    placeholder={t("Type project keyword...", "输入关键词选择项目...")}
                  />
                </div>
              ) : null}

              {bots.length > 0 ? (
                <div className="space-y-1">
                  <span className="font-medium text-foreground">
                    {t("Allowed Bots Whitelist (optional)", "允许读取的 Bot 白名单（可选）")}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {bots.map((bot) => (
                      <Button
                        key={bot.id}
                        type="button"
                        size="xs"
                        variant={allowedBotIds.includes(bot.id) ? "default" : "outline"}
                        onClick={() => toggleAllowedBot(bot.id)}
                      >
                        {bot.name}
                      </Button>
                    ))}
                  </div>
                </div>
              ) : null}

              <label className="block space-y-1">
                <span className="font-medium text-foreground">
                  {t(
                    "Allowed Skill IDs (optional CSV)",
                    "允许注入的 Skill ID 白名单（可选，逗号分隔）",
                  )}
                </span>
                <Input
                  size="sm"
                  font="mono"
                  value={allowedSkillIdsCsv}
                  onChange={(e) => setAllowedSkillIdsCsv(e.target.value)}
                  placeholder="skill-deploy, skill-audit"
                />
              </label>

              <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2">
                <div>
                  <div className="font-medium text-foreground">
                    {t("Require approval before each use", "每次运行时解密前需要审批")}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {t(
                      "Pause and ask the user whenever a tool requests this secret.",
                      "高敏感凭证可开启此项，每次调用前需人工确认。",
                    )}
                  </div>
                </div>
                <Switch size="sm" checked={requireApproval} onCheckedChange={setRequireApproval} />
              </div>
            </DialogPanel>

            <DialogFooter>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setSecretDialogOpen(false)}
              >
                {t("Cancel", "取消")}
              </Button>
              <Button type="submit" size="sm" disabled={busyKey === "save-secret"}>
                {busyKey === "save-secret"
                  ? t("Encrypting...", "加密保存中...")
                  : t("Save Secret", "加密保存")}
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>

      {/* Encrypted Vault Export Modal */}
      <Dialog open={exportModalOpen} onOpenChange={setExportModalOpen}>
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t("Export Encrypted Vault (.botvis-vault.enc)", "加密导出密钥库")}
            </DialogTitle>
            <DialogDescription>
              {t(
                "Set a dedicated migration passphrase. Botvis derives an encryption key via scrypt and encrypts with AES-256-GCM. Plaintext export is disabled.",
                "请设置独立的迁移口令。系统将使用 scrypt + AES-256-GCM 生成加密文件，禁止裸明文导出。",
              )}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={(e) => void handleExportVault(e)}>
            <DialogPanel className="space-y-3 text-xs">
              {exportSuccessInfo ? (
                <div className="rounded-lg border border-success/30 bg-success/8 p-2.5 text-foreground">
                  {exportSuccessInfo}
                </div>
              ) : null}

              <label className="block space-y-1">
                <span className="font-medium text-foreground">
                  {t("Migration Passphrase", "迁移口令")}
                </span>
                <Input
                  size="sm"
                  type="password"
                  required
                  value={exportPassphrase}
                  onChange={(e) => setExportPassphrase(e.target.value)}
                  placeholder={t("At least 6 characters", "至少 6 位字符")}
                />
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-foreground">
                  {t("Confirm Passphrase", "确认口令")}
                </span>
                <Input
                  size="sm"
                  type="password"
                  required
                  value={exportPassphraseConfirm}
                  onChange={(e) => setExportPassphraseConfirm(e.target.value)}
                />
              </label>
            </DialogPanel>

            <DialogFooter>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setExportModalOpen(false)}
              >
                {t("Close", "关闭")}
              </Button>
              <Button type="submit" size="sm" disabled={busyKey === "export-vault"}>
                <DownloadIcon className="size-3.5" />
                {busyKey === "export-vault"
                  ? t("Encrypting...", "正在加密...")
                  : t("Download .botvis-vault.enc", "下载加密文件")}
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>

      {/* Vault Import Modal (.botvis-vault.enc or .env) */}
      <Dialog open={importModalOpen} onOpenChange={setImportModalOpen}>
        <DialogPopup className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("Import Secrets into Vault", "导入密钥至密钥库")}</DialogTitle>
            <DialogDescription>
              {t(
                "Import an encrypted .botvis-vault.enc package or one-way import a .env file. Preview conflicts before applying.",
                "支持导入加密的 .botvis-vault.enc 文件或单向导入 .env 文件。执行前可先预览冲突差异。",
              )}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel className="max-h-[70vh] space-y-3 overflow-y-auto text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant={importFormat === "botvis_vault" ? "default" : "outline"}
                  onClick={() => {
                    setImportFormat("botvis_vault");
                    setImportPreview(null);
                  }}
                >
                  .botvis-vault.enc
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={importFormat === "dotenv" ? "default" : "outline"}
                  onClick={() => {
                    setImportFormat("dotenv");
                    setImportPreview(null);
                  }}
                >
                  .env
                </Button>
              </div>

              <label className="flex items-center gap-2">
                <span className="font-medium text-foreground">
                  {t("Conflict Strategy:", "冲突策略:")}
                </span>
                <select
                  className="h-7 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                  value={importStrategy}
                  onChange={(e) => setImportStrategy(e.target.value as VaultImportStrategy)}
                >
                  <option value="skip">{t("skip (Keep existing)", "skip（保留现有）")}</option>
                  <option value="overwrite">{t("overwrite (Replace)", "overwrite（覆盖）")}</option>
                  <option value="rename">{t("rename (Keep both)", "rename（重命名并存）")}</option>
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted-foreground">
                {importFormat === "botvis_vault"
                  ? t(
                      "Upload .botvis-vault.enc or paste its JSON content:",
                      "上传 .botvis-vault.enc 文件或粘贴内容:",
                    )
                  : t(
                      "Upload .env or paste KEY=VALUE lines (delete plaintext source after import):",
                      "上传 .env 或粘贴 KEY=VALUE（导入后请及时清理原始明文文件）:",
                    )}
              </span>
              <input
                type="file"
                accept={importFormat === "botvis_vault" ? ".enc,.json" : ".env,.txt"}
                onChange={(e) => readFileIntoSetter(e, setImportPayload)}
                className="text-xs text-muted-foreground"
              />
            </div>

            <Textarea
              rows={4}
              value={importPayload}
              onChange={(e) => setImportPayload(e.target.value)}
              placeholder={
                importFormat === "botvis_vault"
                  ? '{"format": "botvis-vault-enc-v1", ...}'
                  : "CLOUDFLARE_API_TOKEN=...\nDATABASE_URL=..."
              }
            />

            {importFormat === "botvis_vault" ? (
              <label className="block space-y-1">
                <span className="font-medium text-foreground">
                  {t("Migration Passphrase", "解密口令")}
                </span>
                <Input
                  size="sm"
                  type="password"
                  value={importPassphrase}
                  onChange={(e) => setImportPassphrase(e.target.value)}
                  placeholder={t("Enter export passphrase", "输入导出时设置的口令")}
                />
              </label>
            ) : null}

            {importPreview ? (
              <div className="space-y-2 rounded-lg border border-border bg-background p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">
                    {t(
                      `Preview: ${importPreview.total} total (${importPreview.newCount} new, ${importPreview.conflictCount} conflicts)`,
                      `差异预览：共 ${importPreview.total} 条（新增 ${importPreview.newCount}，冲突 ${importPreview.conflictCount}）`,
                    )}
                  </span>
                </div>
                {importPreview.warnings.length > 0 ? (
                  <ul className="list-disc pl-4 text-warning-foreground">
                    {importPreview.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                ) : null}
                <div className="max-h-40 space-y-1 overflow-y-auto">
                  {importPreview.items.map((item) => (
                    <div
                      key={`${item.key}:${item.resolvedKey}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-1.5"
                    >
                      <div className="flex items-center gap-1.5 font-mono text-[11px]">
                        <span>{item.key}</span>
                        {item.resolvedKey !== item.key ? (
                          <span className="text-muted-foreground">→ {item.resolvedKey}</span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {item.conflict ? (
                          <Badge size="sm" variant="warning">
                            {t("conflict", "冲突")}
                          </Badge>
                        ) : null}
                        <Badge
                          size="sm"
                          variant={
                            item.action === "skip"
                              ? "outline"
                              : item.action === "overwrite"
                                ? "error"
                                : "success"
                          }
                        >
                          {item.action}
                        </Badge>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {importResult ? (
              <div className="rounded-lg border border-success/30 bg-success/8 p-3 text-foreground">
                {t(
                  `Import finished: ${importResult.imported} imported, ${importResult.overwritten} overwritten, ${importResult.renamed} renamed, ${importResult.skipped} skipped.`,
                  `导入完成：新增 ${importResult.imported}，覆盖 ${importResult.overwritten}，重命名 ${importResult.renamed}，跳过 ${importResult.skipped}。`,
                )}
              </div>
            ) : null}
          </DialogPanel>

          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setImportModalOpen(false)}
            >
              {t("Close", "关闭")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busyKey !== null || !importPayload.trim()}
              onClick={() => void handlePreviewVaultImport()}
            >
              {busyKey === "preview-import"
                ? t("Previewing...", "正在预览...")
                : t("Preview Diff", "预览差异")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busyKey !== null || !importPayload.trim()}
              onClick={() => void handleApplyVaultImport()}
            >
              {busyKey === "apply-import"
                ? t("Importing...", "导入中...")
                : t("Apply Import", "确认导入")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );

  if (embedded) return body;

  return (
    <BotvisShell
      section="vault"
      title={t(BOTVIS_V02_LABELS.vault.title[0], BOTVIS_V02_LABELS.vault.title[1])}
      actions={headerActions}
    >
      {body}
    </BotvisShell>
  );
}

export default function BotvisVaultView() {
  return <BotvisVaultContent embedded={false} />;
}

export function BotvisVaultSettingsPage() {
  return (
    <div className="p-4 sm:p-6">
      <BotvisVaultContent embedded />
    </div>
  );
}
