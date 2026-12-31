import { lazy, Suspense, useCallback, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  CheckCircle2Icon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  FileTextIcon,
  FolderArchiveIcon,
  FolderOpenIcon,
  GlobeIcon,
  HardDriveIcon,
  ImageIcon,
  KeyRoundIcon,
  LayersIcon,
  LayoutGridIcon,
  ListIcon,
  MusicIcon,
  PackageIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  SendIcon,
  Settings2Icon,
  Table2Icon,
  Trash2Icon,
  UploadIcon,
  XCircleIcon,
} from "lucide-react";
import type {
  AssetHubAsset,
  AssetHubAssetCategory,
  AssetHubContentPackage,
  AssetHubMediaType,
  AssetHubPackageAssetRole,
  AssetHubPackageAttachedAsset,
  AssetHubPackageStatus,
  AssetHubPlatform,
  AssetHubProject,
  AssetHubProjectType,
  AssetHubScope,
  LocalAssetHubStatus,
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
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { readLocalApi } from "~/localApi";
import { setSidebarAssetHubEnabled } from "~/sidebarViewMode/sidebarViewMode";

import {
  AuthenticatedAudio,
  AuthenticatedImage,
  AuthenticatedVideo,
} from "../components/AuthenticatedMedia.tsx";
import { useWorkspaceTab } from "./useWorkspaceTab.ts";
import { BotvisShell } from "../components/BotvisShell.tsx";
import { BotvisAssetsContent } from "./BotvisAssetsView.tsx";
import {
  bumpBotvisEventVersion,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import {
  AssetHubPreviewLightbox,
  AssetHubPreviewStage,
  formatMediaDuration,
  getMediaFormatBadge,
  type PreviewableMediaItem,
} from "./AssetHubMediaPreview.tsx";

function packageAssetRoleLabel(role: string, t: (en: string, zh: string) => string): string {
  switch (role) {
    case "cover":
      return t("Cover", "封面");
    case "primary_media":
      return t("Primary", "主素材");
    case "carousel_slide":
      return t("Slide", "轮播图");
    default:
      return t("Attachment", "附件");
  }
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

function packageStatusLabel(
  status: AssetHubPackageStatus,
  t: (en: string, zh: string) => string,
): { label: string; variant: "default" | "secondary" | "outline" | "destructive" } {
  switch (status) {
    case "pending_review":
      return { label: t("Pending Review", "待审核"), variant: "secondary" };
    case "approved":
      return { label: t("Approved", "已过审"), variant: "default" };
    case "published":
      return { label: t("Published", "已发布"), variant: "default" };
    case "scheduled":
      return { label: t("Scheduled", "已排期"), variant: "outline" };
    case "revision_requested":
      return { label: t("Needs Revision", "退回修改"), variant: "destructive" };
    case "archived":
      return { label: t("Archived", "已归档"), variant: "outline" };
  }
}

function storageSourceLabel(
  source: LocalAssetHubStatus["storageSource"],
  t: (en: string, zh: string) => string,
): string {
  switch (source) {
    case "custom":
      return t("Custom Directory", "自定义目录");
    case "auto_windows_drive":
      return t("Auto-adapted (Windows Data Drive)", "自动适配 (Windows 大空间数据盘)");
    case "auto_macos_home":
      return t("Auto-adapted (macOS Internal Volume)", "自动适配 (macOS 本机主卷)");
    case "auto_macos_volume":
      return t("Auto-adapted (macOS Large Volume)", "自动适配 (macOS 大容量卷)");
    case "auto_linux_mount":
      return t("Auto-adapted (Linux Large Mount)", "自动适配 (Linux 大容量挂载点)");
    case "default_fallback":
      return t("Default Directory", "系统默认目录");
  }
}

async function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

function CopyButton({ value, label }: { readonly value: string; readonly label?: string }) {
  const [copied, setCopied] = useState(false);
  const t = useBotvisText();
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1600);
        });
      }}
    >
      {copied ? (
        <CheckIcon className="size-3.5 text-emerald-500" />
      ) : (
        <CopyIcon className="size-3.5" />
      )}
      <span>{copied ? t("Copied", "已复制") : (label ?? t("Copy", "复制"))}</span>
    </Button>
  );
}

function AssetHubSettingsPanel({
  status,
  onStatusUpdated,
  showOpenHubButton = false,
  fullWidth = false,
}: {
  readonly status: LocalAssetHubStatus;
  readonly onStatusUpdated: (next: LocalAssetHubStatus) => void;
  readonly showOpenHubButton?: boolean;
  readonly fullWidth?: boolean;
}) {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const t = useBotvisText();

  const [dirDraft, setDirDraft] = useState<string | null>(null);
  const [portDraft, setPortDraft] = useState<string | null>(null);
  const [retentionDraft, setRetentionDraft] = useState<string | null>(null);
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const dirInput = dirDraft ?? status.customStorageDir ?? "";
  const portInput = portDraft ?? String(status.apiPort);
  const retentionInput = retentionDraft ?? String(status.stagingRetentionDays ?? 14);
  const setDirInput = (value: string) => setDirDraft(value);
  const setPortInput = (value: string) => setPortDraft(value);
  const setRetentionInput = (value: string) => setRetentionDraft(value);

  const applySettings = useCallback(
    async (
      key: string,
      patch: Parameters<typeof api.updateAssetHubSettings>[0],
      successMessage?: string,
    ) => {
      setBusy(key);
      setError(null);
      setNotice(null);
      try {
        const next = await api.updateAssetHubSettings(patch);
        setDirDraft(null);
        setPortDraft(null);
        setRetentionDraft(null);
        setSidebarAssetHubEnabled(next.enabled);
        onStatusUpdated(next);
        bumpBotvisEventVersion();
        if (successMessage) setNotice(successMessage);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(null);
      }
    },
    [api, onStatusUpdated],
  );

  const handlePickFolder = useCallback(async () => {
    const localApi = readLocalApi();
    if (!localApi?.dialogs?.pickFolder) {
      setError(
        t(
          "Folder picker is available in the desktop app. In browser mode, paste the directory path directly.",
          "桌面端支持系统文件夹选择器；浏览器模式下请直接粘贴目录路径。",
        ),
      );
      return;
    }
    try {
      const picked = await localApi.dialogs.pickFolder({
        initialPath: status.effectiveStorageDir,
      });
      if (picked) {
        setDirDraft(picked);
        await applySettings(
          "dir",
          { customStorageDir: picked },
          t("Storage directory updated.", "保存目录已更新。"),
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [applySettings, status.effectiveStorageDir, t]);

  const diskTotal = status.stats?.diskTotalBytes ?? 0;
  const diskFree = status.stats?.diskFreeBytes ?? 0;
  const mediaBytes = status.stats?.totalMediaBytes ?? 0;
  const diskUsedPct =
    diskTotal > 0
      ? Math.min(100, Math.max(0, Math.round(((diskTotal - diskFree) / diskTotal) * 100)))
      : 0;

  return (
    <div
      className={
        fullWidth
          ? "flex w-full min-w-0 flex-col gap-4"
          : "mx-auto flex w-full max-w-4xl flex-col gap-5"
      }
    >
      {error ? (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      ) : null}

      {/* Master Toggle Card */}
      <section className="workspace-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2">
              <FolderArchiveIcon className="size-4 text-primary" />
              <h2 className="text-sm font-semibold text-foreground">
                {t("Data Hub (Local Storage & API)", "数据中心（本地存储与插件服务）")}
              </h2>
              <Badge variant={status.enabled ? "default" : "secondary"}>
                {status.enabled
                  ? status.serverListening
                    ? t(`Active · Port ${status.apiPort}`, `运行中 · 端口 ${status.apiPort}`)
                    : t("Enabled", "已开启")
                  : t("Disabled", "已关闭")}
              </Badge>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t(
                "Manage files, content packages and business tables locally. Connect Bots and integrations through MCP or the local API.",
                "集中管理本地文件、内容包和自定义业务表。通过 MCP 或本地 API 连接 Bot 和外部应用。",
              )}
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            {showOpenHubButton && status.enabled ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void navigate({ to: "/$", params: { _splat: "assets" } })}
              >
                <FolderArchiveIcon className="size-3.5" />
                <span>{t("Open Data Hub", "打开数据中心")}</span>
              </Button>
            ) : null}
            <Switch
              checked={status.enabled}
              disabled={busy !== null}
              aria-label={t("Enable Data Hub local storage", "启用数据中心本地存储")}
              onCheckedChange={(checked) => {
                void applySettings(
                  "toggle",
                  { enabled: Boolean(checked) },
                  checked
                    ? t("Data Hub enabled.", "已开启数据中心。")
                    : t("Data Hub disabled.", "已关闭数据中心。"),
                );
              }}
            />
          </div>
        </div>
      </section>

      {/* Pending Archive Retention Policy Card */}
      <section className="workspace-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ClockIcon className="size-4 text-amber-600 dark:text-amber-400" />
            <h3 className="text-sm font-semibold text-foreground">
              {t("Pending Archive Retention Policy", "待归档保留策略")}
            </h3>
          </div>
          <Badge variant="outline">
            {t(
              `Current: ${status.stagingRetentionDays} days`,
              `当前：${status.stagingRetentionDays} 天`,
            )}
          </Badge>
        </div>

        <p className="text-xs leading-relaxed text-muted-foreground">
          {t(
            "Session-generated images, videos, audio, and office documents (Word, PDF, Excel, PPT) are staged in Pending Archive by default and automatically cleaned up after the retention period or when the source session is compacted. Ordinary chat replies are never auto-saved. Items explicitly saved to Assets are kept permanently.",
            "会话产生的图片、视频、音频及 Word/PDF/Excel/PPT 办公文档默认进入「待归档」临时保留，超过设定天数或原会话被压缩后将自动清理；普通对话文本结论不会自动归集。用户主动点击「保存到资产」的内容永久保留，不受自动清理影响。",
          )}
        </p>

        <div className="flex flex-wrap items-center gap-2">
          {[7, 14, 30, 90].map((days) => (
            <Button
              key={days}
              type="button"
              size="xs"
              variant={status.stagingRetentionDays === days ? "default" : "outline"}
              disabled={busy !== null}
              onClick={() => {
                setRetentionInput(String(days));
                void applySettings(
                  `retention-${days}`,
                  { stagingRetentionDays: days },
                  t(
                    `Pending Archive retention set to ${days} days.`,
                    `待归档默认保留天数已设为 ${days} 天。`,
                  ),
                );
              }}
            >
              {t(`${days} days`, `${days} 天`)}
            </Button>
          ))}

          <div className="ml-auto flex items-center gap-2">
            <Input
              type="number"
              min={1}
              max={365}
              value={retentionInput}
              onChange={(e) => setRetentionInput(e.target.value)}
              className="h-8 w-24 font-mono text-xs"
              aria-label={t("Custom retention days", "自定义保留天数")}
            />
            <span className="text-xs text-muted-foreground">{t("days", "天")}</span>
            <Button
              type="button"
              size="xs"
              disabled={
                busy !== null ||
                Number(retentionInput) === status.stagingRetentionDays ||
                !Number.isFinite(Number(retentionInput)) ||
                Number(retentionInput) < 1 ||
                Number(retentionInput) > 365
              }
              onClick={() => {
                const parsed = Math.min(365, Math.max(1, Math.trunc(Number(retentionInput))));
                void applySettings(
                  "retention-custom",
                  { stagingRetentionDays: parsed },
                  t(
                    `Pending Archive retention updated to ${parsed} days.`,
                    `待归档默认保留天数已更新为 ${parsed} 天。`,
                  ),
                );
              }}
            >
              {t("Save Days", "保存天数")}
            </Button>
          </div>
        </div>
      </section>

      {status.enabled ? (
        <>
          {/* Storage Directory & Smart OS Disk Adaptation */}
          <section className="workspace-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <HardDriveIcon className="size-4 text-muted-foreground" />
                <h3 className="text-sm font-semibold text-foreground">
                  {t("Storage Directory & OS Auto-Adaptation", "保存目录与系统空间自动适配")}
                </h3>
              </div>
              <Badge variant="outline">{storageSourceLabel(status.storageSource, t)}</Badge>
            </div>

            <div className="rounded-lg border border-border/70 bg-muted/35 p-3.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-muted-foreground">
                  {t("Current storage path", "当前生效目录")}
                </span>
                <CopyButton value={status.effectiveStorageDir} />
              </div>
              <div className="break-all font-mono text-xs text-foreground">
                {status.effectiveStorageDir}
              </div>
              {status.stats ? (
                <div className="space-y-1.5 pt-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span>
                      {t(
                        `Assets: ${status.stats.totalAssets} (${formatBytes(mediaBytes)}) · Packages: ${status.stats.totalPackages} · Projects: ${status.stats.totalProjects}`,
                        `素材 ${status.stats.totalAssets} 个 (${formatBytes(mediaBytes)}) · 内容包 ${status.stats.totalPackages} 个 · 项目 ${status.stats.totalProjects} 个`,
                      )}
                    </span>
                    <span>
                      {t(
                        `Volume Free: ${formatBytes(diskFree)} / ${formatBytes(diskTotal)}`,
                        `所在磁盘剩余 ${formatBytes(diskFree)} / ${formatBytes(diskTotal)}`,
                      )}
                    </span>
                  </div>
                  {diskTotal > 0 ? (
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-primary/80 transition-all"
                        style={{ width: `${diskUsedPct}%` }}
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="space-y-2">
              <label className="text-xs font-medium text-foreground">
                {t(
                  "Custom storage directory (leave empty for automatic selection)",
                  "自定义保存目录（留空则按系统自动适配大空间目录）",
                )}
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  value={dirInput}
                  onChange={(e) => setDirInput(e.target.value)}
                  placeholder={status.effectiveStorageDir}
                  className="min-w-[240px] flex-1 font-mono text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => void handlePickFolder()}
                >
                  <FolderOpenIcon className="size-3.5" />
                  <span>{t("Choose Folder", "选择目录")}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy !== null || dirInput.trim() === (status.customStorageDir ?? "")}
                  onClick={() =>
                    void applySettings(
                      "dir",
                      { customStorageDir: dirInput.trim() || null },
                      t("Storage directory saved.", "保存目录已保存。"),
                    )
                  }
                >
                  {t("Save Path", "保存路径")}
                </Button>
                {status.customStorageDir ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => {
                      setDirInput("");
                      void applySettings(
                        "dir-reset",
                        { customStorageDir: null },
                        t(
                          "Switched back to OS auto-adapted directory.",
                          "已恢复系统自动适配目录。",
                        ),
                      );
                    }}
                  >
                    <RotateCcwIcon className="size-3.5" />
                    <span>{t("Auto Adapt", "恢复自动适配")}</span>
                  </Button>
                ) : null}
              </div>
            </div>

            {status.diskCandidates.length > 0 ? (
              <div className="space-y-2">
                <div className="text-xs font-medium text-muted-foreground">
                  {t("Detected storage locations on this machine", "本机检测到的可用存储位置")}
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {status.diskCandidates.map((cand) => {
                    const isCurrent = cand.path === status.effectiveStorageDir;
                    return (
                      <div
                        key={cand.path}
                        className={`flex flex-col justify-between gap-2 rounded-lg border p-3 text-xs ${
                          isCurrent
                            ? "border-primary/50 bg-primary/5"
                            : "border-border/70 bg-background"
                        }`}
                      >
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-foreground">{cand.label}</span>
                            <div className="flex items-center gap-1">
                              {cand.recommended ? (
                                <Badge variant="secondary" className="text-[10px]">
                                  {t("Recommended", "推荐")}
                                </Badge>
                              ) : null}
                              {isCurrent ? (
                                <Badge variant="default" className="text-[10px]">
                                  {t("Active", "当前")}
                                </Badge>
                              ) : null}
                            </div>
                          </div>
                          <div className="truncate font-mono text-[11px] text-muted-foreground">
                            {cand.path}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {cand.reason} · {t("Total", "总容量")} {formatBytes(cand.totalBytes)}
                          </div>
                        </div>
                        {!isCurrent && cand.writable ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={busy !== null}
                            onClick={() => {
                              const nextDir = cand.recommended ? null : cand.path;
                              setDirInput(nextDir ?? "");
                              void applySettings(
                                `pick-${cand.path}`,
                                { customStorageDir: nextDir },
                                t("Switched storage directory.", "已切换保存目录。"),
                              );
                            }}
                          >
                            {t("Use This Location", "切换到此目录")}
                          </Button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </section>

          {/* Browser Extension & Remote API Card */}
          <section className="workspace-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GlobeIcon className="size-4 text-muted-foreground" />
                <h3 className="text-sm font-semibold text-foreground">
                  {t(
                    "Browser Extension & Remote API (PAH Compatible)",
                    "浏览器插件与远程访问 API（兼容 PAH）",
                  )}
                </h3>
              </div>
              {status.serverError ? (
                <Badge variant="destructive">{status.serverError}</Badge>
              ) : status.serverListening ? (
                <Badge variant="default">{t("API Listening", "服务运行中")}</Badge>
              ) : (
                <Badge variant="secondary">{t("Standby", "待机")}</Badge>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-border/70 bg-muted/30 p-3 space-y-1.5">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>{t("Local Address (this computer)", "本机连接地址")}</span>
                  <CopyButton value={status.localApiUrl} />
                </div>
                <div className="font-mono text-xs font-medium text-foreground">
                  {status.localApiUrl}
                </div>
              </div>

              <div className="rounded-lg border border-border/70 bg-muted/30 p-3 space-y-1.5">
                <div className="text-xs text-muted-foreground">
                  {t("API Port (1024 - 65535)", "监听端口 (1024 - 65535)")}
                </div>
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    min={1024}
                    max={65535}
                    value={portInput}
                    onChange={(e) => setPortInput(e.target.value)}
                    className="h-7 w-28 font-mono text-xs"
                  />
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busy !== null || Number(portInput) === status.apiPort}
                    onClick={() =>
                      void applySettings(
                        "port",
                        { apiPort: Number(portInput) },
                        t("API port updated.", "API 端口已更新。"),
                      )
                    }
                  >
                    {t("Apply Port", "应用端口")}
                  </Button>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 p-3">
              <div className="space-y-0.5">
                <div className="text-xs font-medium text-foreground">
                  {t("Allow LAN / Other Computers Access", "允许局域网 / 其他电脑访问")}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {t(
                    "Binds 0.0.0.0 so the browser extension on another computer can connect via LAN IP using the API Token below.",
                    "开启后监听 0.0.0.0，其他电脑上的浏览器插件可填写下方局域网地址 + API Token 连接本机数据中心。",
                  )}
                </div>
              </div>
              <Switch
                checked={status.allowRemoteAccess}
                disabled={busy !== null}
                onCheckedChange={(checked) =>
                  void applySettings(
                    "remote",
                    { allowRemoteAccess: Boolean(checked) },
                    checked
                      ? t("LAN / remote access enabled.", "已开启局域网访问。")
                      : t("Restricted to localhost only.", "已改为仅限本机访问。"),
                  )
                }
              />
            </div>

            {status.allowRemoteAccess && status.lanApiUrls.length > 0 ? (
              <div className="rounded-lg border border-border/70 bg-muted/25 p-3 space-y-2">
                <div className="text-xs font-medium text-foreground">
                  {t("LAN Addresses for Other Devices", "供其他电脑连接使用的局域网地址")}
                </div>
                <div className="flex flex-col gap-1.5">
                  {status.lanApiUrls.map((url) => (
                    <div key={url} className="flex items-center justify-between gap-2">
                      <code className="font-mono text-xs text-foreground">{url}</code>
                      <CopyButton value={url} />
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="rounded-lg border border-border/70 bg-muted/25 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <KeyRoundIcon className="size-3.5 text-muted-foreground" />
                  <span>
                    {t(
                      "API Token (for Browser Extension / Remote Clients)",
                      "API Token（浏览器插件 / 远程连接凭据）",
                    )}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setShowToken((prev) => !prev)}
                  >
                    {showToken ? (
                      <EyeOffIcon className="size-3.5" />
                    ) : (
                      <EyeIcon className="size-3.5" />
                    )}
                    <span>{showToken ? t("Hide", "隐藏") : t("Reveal", "显示")}</span>
                  </Button>
                  <CopyButton value={status.apiToken} label={t("Copy Token", "复制 Token")} />
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() =>
                      void applySettings(
                        "rotate",
                        { rotateToken: true },
                        t("API Token rotated.", "API Token 已重置。"),
                      )
                    }
                  >
                    <RefreshCwIcon className="size-3" />
                    <span>{t("Rotate", "重置")}</span>
                  </Button>
                </div>
              </div>
              <div className="break-all font-mono text-xs text-muted-foreground">
                {showToken
                  ? status.apiToken
                  : `${status.apiToken.slice(0, 9)}${"•".repeat(20)}${status.apiToken.slice(-4)}`}
              </div>
              <p className="text-[11px] text-muted-foreground">
                {t(
                  "In the PAH Publisher browser extension, open Connection Settings, select Custom Address (or Local Botvis), paste the address above, and authenticate with Cookie/Local mode (on this machine) or API Token (on any machine).",
                  "在 PAH 发布助手浏览器插件中点击「连接设置」，选择「本地 Botvis 资产库」或「自定义地址」，填入上方地址即可连接（本机支持免密直连，跨电脑请使用 API Token 模式）。",
                )}
              </p>
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}

const BusinessTables = lazy(async () => ({
  default: (await import("./DataHubTables.tsx")).DataHubTables,
}));
const BusinessTools = lazy(async () => ({
  default: (await import("./DataHubTools.tsx")).DataHubTools,
}));
const DistributionDashboardPanel = lazy(async () => ({
  default: (await import("./DistributionDashboardPanel.tsx")).DistributionDashboardPanel,
}));

function BotvisAssetHubContent({ embedded }: { readonly embedded: boolean }) {
  const api = useBotvisApi();
  const t = useBotvisText();

  const [status, setStatus] = useState<LocalAssetHubStatus | null>(null);
  const [projects, setProjects] = useState<AssetHubProject[]>([]);
  const [platforms, setPlatforms] = useState<AssetHubPlatform[]>([]);
  const [assets, setAssets] = useState<AssetHubAsset[]>([]);
  const [packages, setPackages] = useState<AssetHubContentPackage[]>([]);
  const [bots, setBots] = useState<{ id: string; name: string }[]>([]);
  const [tableVersion, setTableVersion] = useState(0);
  const [stagingCount, setStagingCount] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useWorkspaceTab(
    "assets",
    embedded ? "settings" : "tables",
    embedded,
  );
  const [filterProjectId, setFilterProjectId] = useState("");
  const [filterPlatform, setFilterPlatform] = useState("");
  const [filterPlatformPublishStatus, setFilterPlatformPublishStatus] = useState<
    "all" | "unpublished" | "published"
  >("all");
  const [filterStatus, setFilterStatus] = useState("");
  const [filterScope, setFilterScope] = useState<AssetHubScope | "all">("all");
  const [filterMediaType, setFilterMediaType] = useState<AssetHubMediaType | "">("");
  const [searchQuery, setSearchQuery] = useState("");

  // Dialogs
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [projectType, setProjectType] = useState<AssetHubProjectType>("website");
  const [projectCategory, setProjectCategory] = useState("");
  const [projectDescription, setProjectDescription] = useState("");

  const [assetDialogOpen, setAssetDialogOpen] = useState(false);
  const [assetTitle, setAssetTitle] = useState("");
  const [assetProjectId, setAssetProjectId] = useState("");
  const [assetScope, setAssetScope] = useState<AssetHubScope>("project");
  const [assetCategory, setAssetCategory] = useState<AssetHubAssetCategory>("final_creative");
  const [assetTags, setAssetTags] = useState("");
  const [assetLocalPath, setAssetLocalPath] = useState("");
  const [assetSelectedFile, setAssetSelectedFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [packageDialogOpen, setPackageDialogOpen] = useState(false);
  const [pkgProjectId, setPkgProjectId] = useState("");
  const [pkgPlatform, setPkgPlatform] = useState("xiaohongshu");
  const [pkgTargetPlatforms, setPkgTargetPlatforms] = useState<string[]>(["xiaohongshu"]);
  const [pkgTitle, setPkgTitle] = useState("");
  const [pkgBody, setPkgBody] = useState("");
  const [pkgHashtags, setPkgHashtags] = useState("");
  const [pkgFirstComment, setPkgFirstComment] = useState("");
  const [pkgStatus, setPkgStatus] = useState<AssetHubPackageStatus>("pending_review");
  const [pkgSelectedAssets, setPkgSelectedAssets] = useState<
    Array<{ asset_id: string; role_in_package: AssetHubPackageAssetRole }>
  >([]);

  const [publishDialogPkg, setPublishDialogPkg] = useState<AssetHubContentPackage | null>(null);
  const [publishPlatform, setPublishPlatform] = useState("");
  const [publishPostUrl, setPublishPostUrl] = useState("");
  const [inlinePubPlatform, setInlinePubPlatform] = useState<Record<string, string>>({});
  const [inlinePubTime, setInlinePubTime] = useState<Record<string, string>>({});
  const [inlinePubUrl, setInlinePubUrl] = useState<Record<string, string>>({});
  const [addTargetPlatformDraft, setAddTargetPlatformDraft] = useState<Record<string, string>>({});

  const [selectedPackageId, setSelectedPackageId] = useState<string | null>(null);
  const [selectedAttachmentKey, setSelectedAttachmentKey] = useState<string | null>(null);
  const [reviewFeedback, setReviewFeedback] = useState("");
  const [assetViewMode, setAssetViewMode] = useState<"grid" | "list">("grid");
  const [inlinePlayingAssetId, setInlinePlayingAssetId] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{
    readonly items: readonly PreviewableMediaItem[];
    readonly initialIndex: number;
    readonly autoPlayVideo?: boolean;
  } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const nextStatus = await api.getAssetHubStatus();
      setStatus(nextStatus);
      setSidebarAssetHubEnabled(nextStatus.enabled);
      if (!nextStatus.enabled || embedded) {
        setLoading(false);
        return;
      }
      const [nextProjects, nextPlatforms, nextAssets, nextPackages, nextStaging, nextBots] =
        await Promise.all([
          api.listAssetHubProjects({ includeInactive: true }),
          api.listAssetHubPlatforms(true),
          api.listAssetHubAssets({ limit: 200 }),
          api.listAssetHubPackages({ limit: 200 }),
          api.listAssets({ lifecycle: "staging", limit: 500 }),
          api.listBots(),
        ]);
      setProjects(nextProjects);
      setPlatforms(nextPlatforms);
      setAssets(nextAssets);
      setPackages(nextPackages);
      setStagingCount(nextStaging.length);
      setBots(nextBots.map(({ id, name }) => ({ id, name })));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [api, embedded]);

  useBotvisRefreshEffect(loadAll);

  const platformNameBySlug = useMemo(
    () => new Map(platforms.map((p) => [p.slug, p.name] as const)),
    [platforms],
  );

  const filteredPackages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const targetPlat = filterPlatform.trim().toLowerCase();
    return packages.filter((pkg) => {
      if (filterProjectId && pkg.project_id !== filterProjectId) return false;
      if (targetPlat) {
        const publishedSet = new Set(
          pkg.publish_records
            .filter((r) => r.status === "published")
            .map((r) => r.platform.trim().toLowerCase()),
        );
        const isPublishedOnTarget = publishedSet.has(targetPlat);
        if (filterPlatformPublishStatus === "published") {
          if (!isPublishedOnTarget) return false;
        } else if (filterPlatformPublishStatus === "unpublished") {
          if (isPublishedOnTarget) return false;
        } else {
          const allPlats = new Set([
            pkg.platform.toLowerCase(),
            ...pkg.target_platforms.map((p) => p.toLowerCase()),
            ...publishedSet,
          ]);
          if (!allPlats.has(targetPlat)) return false;
        }
      }
      if (filterStatus && pkg.status !== filterStatus) return false;
      if (q) {
        const hay =
          `${pkg.title ?? ""} ${pkg.body_text} ${pkg.hashtags.join(" ")} ${pkg.project_name ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    packages,
    filterProjectId,
    filterPlatform,
    filterPlatformPublishStatus,
    filterStatus,
    searchQuery,
  ]);

  const publishedPlatformsByAssetId = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const pkg of packages) {
      const pubPlats = Array.from(
        new Set(
          pkg.publish_records
            .filter((r) => r.status === "published")
            .map((r) => r.platform.trim().toLowerCase()),
        ),
      );
      if (pubPlats.length === 0) continue;
      for (const att of pkg.attached_assets) {
        const existing = map.get(att.asset_id) ?? [];
        const merged = Array.from(new Set([...existing, ...pubPlats]));
        map.set(att.asset_id, merged);
      }
    }
    return map;
  }, [packages]);

  const filteredAssets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return assets.filter((asset) => {
      if (filterScope === "public" && asset.scope !== "public" && !asset.is_public_shared)
        return false;
      if (filterScope === "project" && asset.scope !== "project") return false;
      if (filterProjectId && asset.project_id !== filterProjectId) return false;
      if (filterMediaType && asset.media_type !== filterMediaType) return false;
      if (q) {
        const hay =
          `${asset.title} ${asset.description ?? ""} ${asset.tags.join(" ")} ${asset.original_filename ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [assets, filterScope, filterProjectId, filterMediaType, searchQuery]);

  const toAssetPreviewItem = useCallback(
    (asset: AssetHubAsset): PreviewableMediaItem => ({
      id: asset.id,
      title: asset.title,
      media_type: asset.media_type,
      mime_type: asset.mime_type,
      original_filename: asset.original_filename,
      media_url: api.resolveAssetHubMediaUrl(asset.r2_key),
      thumbnail_url: asset.thumbnail_r2_key
        ? api.resolveAssetHubMediaUrl(asset.thumbnail_r2_key)
        : null,
      file_size_bytes: asset.file_size_bytes,
      width: asset.width,
      height: asset.height,
      duration_sec: asset.duration_sec,
      description: asset.description,
      local_file_path: asset.local_file_path,
    }),
    [api],
  );

  const toAttachedPreviewItem = useCallback(
    (att: AssetHubPackageAttachedAsset): PreviewableMediaItem => ({
      id: att.asset_id,
      title: att.title,
      media_type: att.media_type,
      mime_type: att.mime_type,
      media_url: api.resolveAssetHubMediaUrl(att.r2_key),
      thumbnail_url: att.thumbnail_r2_key
        ? api.resolveAssetHubMediaUrl(att.thumbnail_r2_key)
        : null,
      file_size_bytes: att.file_size_bytes,
      width: att.width,
      height: att.height,
      duration_sec: att.duration_sec,
      role_label: packageAssetRoleLabel(att.role_in_package, t),
    }),
    [api, t],
  );

  const filteredAssetPreviewItems = useMemo(
    () => filteredAssets.map(toAssetPreviewItem),
    [filteredAssets, toAssetPreviewItem],
  );

  const activePackage = useMemo(
    () =>
      filteredPackages.find((pkg) => pkg.id === selectedPackageId) ?? filteredPackages[0] ?? null,
    [filteredPackages, selectedPackageId],
  );

  const activePackagePreviewItems = useMemo(() => {
    if (!activePackage) return [];
    const sorted = [...activePackage.attached_assets].sort((a, b) => {
      // Put primary video first so video packages immediately show the video player!
      const score = (item: AssetHubPackageAttachedAsset) =>
        item.media_type === "video"
          ? 0
          : item.role_in_package === "primary_media"
            ? 1
            : item.role_in_package === "cover"
              ? 2
              : 3;
      return score(a) - score(b) || a.sort_order - b.sort_order;
    });
    return sorted.map(toAttachedPreviewItem);
  }, [activePackage, toAttachedPreviewItem]);

  const activePackageAttachmentIdx = useMemo(() => {
    if (!activePackage || activePackagePreviewItems.length === 0) return 0;
    if (selectedAttachmentKey) {
      const idx = activePackagePreviewItems.findIndex(
        (item) => `${activePackage.id}:${item.id}` === selectedAttachmentKey,
      );
      if (idx >= 0) return idx;
    }
    return 0;
  }, [activePackage, activePackagePreviewItems, selectedAttachmentKey]);

  const packageCountByProject = useMemo(() => {
    const map = new Map<string, number>();
    for (const pkg of packages) {
      map.set(pkg.project_id, (map.get(pkg.project_id) ?? 0) + 1);
    }
    return map;
  }, [packages]);

  const assetCountByProject = useMemo(() => {
    const map = new Map<string, number>();
    for (const asset of assets) {
      if (asset.project_id) {
        map.set(asset.project_id, (map.get(asset.project_id) ?? 0) + 1);
      }
    }
    return map;
  }, [assets]);

  const handleCreateProject = async () => {
    if (!projectName.trim()) return;
    setBusyAction("create-project");
    setError(null);
    try {
      await api.createAssetHubProject({
        name: projectName.trim(),
        project_type: projectType,
        category: projectCategory.trim() || null,
        description: projectDescription.trim() || null,
      });
      setProjectDialogOpen(false);
      setProjectName("");
      setProjectCategory("");
      setProjectDescription("");
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncBotvisProjects = async () => {
    setBusyAction("sync-projects");
    setError(null);
    try {
      await api.syncBotvisProjectsToAssetHub();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveAsset = async () => {
    if (!assetSelectedFile && !assetLocalPath.trim()) {
      setError(t("Choose a file or enter a local file path.", "请选择文件或填写本地文件路径。"));
      return;
    }
    setBusyAction("create-asset");
    setError(null);
    try {
      const tags = assetTags
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (assetSelectedFile) {
        const base64 = await readFileAsBase64(assetSelectedFile);
        await api.createAssetHubAsset({
          project_id: assetScope === "project" ? assetProjectId || projects[0]?.id || null : null,
          scope: assetScope,
          title: assetTitle.trim() || assetSelectedFile.name,
          asset_category: assetCategory,
          original_filename: assetSelectedFile.name,
          mime_type: assetSelectedFile.type || null,
          content_base64: base64,
          tags,
        });
      } else {
        await api.createAssetHubAsset({
          project_id: assetScope === "project" ? assetProjectId || projects[0]?.id || null : null,
          scope: assetScope,
          title: assetTitle.trim() || assetLocalPath.trim().split(/[/\\]/).pop() || "Asset",
          asset_category: assetCategory,
          source_file_path: assetLocalPath.trim(),
          tags,
        });
      }
      setAssetDialogOpen(false);
      setAssetTitle("");
      setAssetTags("");
      setAssetLocalPath("");
      setAssetSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreatePackage = async () => {
    setBusyAction("create-package");
    setError(null);
    try {
      const hashtags = pkgHashtags
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const mergedTargets = Array.from(
        new Set([pkgPlatform || "xiaohongshu", ...pkgTargetPlatforms].map((s) => s.toLowerCase())),
      );
      await api.createAssetHubPackage({
        project_id: pkgProjectId || projects[0]?.id || undefined,
        platform: pkgPlatform || "xiaohongshu",
        target_platforms: mergedTargets,
        title: pkgTitle.trim() || null,
        body_text: pkgBody,
        first_comment: pkgFirstComment.trim() || null,
        hashtags,
        status: pkgStatus,
        attached_assets: pkgSelectedAssets.map((item, idx) => ({
          asset_id: item.asset_id,
          role_in_package: item.role_in_package,
          sort_order: idx,
        })),
      });
      setPackageDialogOpen(false);
      setPkgTitle("");
      setPkgBody("");
      setPkgHashtags("");
      setPkgFirstComment("");
      setPkgTargetPlatforms(["xiaohongshu"]);
      setPkgSelectedAssets([]);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleTogglePlatformPublished = async (
    pkg: AssetHubContentPackage,
    platformSlug: string,
    markPublished: boolean,
  ) => {
    const slug = platformSlug.trim().toLowerCase();
    if (!slug) return;
    setBusyAction(`plat-toggle-${pkg.id}-${slug}`);
    setError(null);
    try {
      if (markPublished) {
        await api.createAssetHubPublishRecord({
          package_id: pkg.id,
          platform: slug,
          status: "published",
        });
      } else {
        const matching = pkg.publish_records.filter(
          (r) => r.status === "published" && r.platform.trim().toLowerCase() === slug,
        );
        for (const rec of matching) {
          await api.deleteAssetHubPublishRecord(rec.id);
        }
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddTargetPlatform = async (pkg: AssetHubContentPackage, slug: string) => {
    const clean = slug.trim().toLowerCase();
    if (!clean) return;
    setBusyAction(`add-target-${pkg.id}`);
    setError(null);
    try {
      const nextTargets = Array.from(
        new Set([pkg.platform, ...pkg.target_platforms, clean].map((p) => p.toLowerCase())),
      );
      await api.updateAssetHubPackage(pkg.id, { target_platforms: nextTargets });
      setAddTargetPlatformDraft((prev) => ({ ...prev, [pkg.id]: "" }));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleInlineRecordPublish = async (pkg: AssetHubContentPackage) => {
    const publishedSet = new Set(
      pkg.publish_records
        .filter((r) => r.status === "published")
        .map((r) => r.platform.trim().toLowerCase()),
    );
    const defaultPlatform =
      pkg.target_platforms.find((p) => !publishedSet.has(p.toLowerCase())) ?? pkg.platform;
    const platformSlug = (inlinePubPlatform[pkg.id] ?? defaultPlatform).trim().toLowerCase();
    if (!platformSlug) return;
    const rawTime = (inlinePubTime[pkg.id] ?? "").trim();
    let publishedAtIso: string | undefined;
    if (rawTime) {
      const parsed = new Date(rawTime);
      if (Number.isNaN(parsed.getTime())) {
        setError(t("Invalid publish time.", "发布时间格式无效。"));
        return;
      }
      publishedAtIso = parsed.toISOString();
    }
    const postUrl = (inlinePubUrl[pkg.id] ?? "").trim();
    setBusyAction(`inline-pub-${pkg.id}`);
    setError(null);
    try {
      await api.createAssetHubPublishRecord({
        package_id: pkg.id,
        platform: platformSlug,
        post_url: postUrl || null,
        published_at: publishedAtIso,
        status: "published",
      });
      setInlinePubUrl((prev) => ({ ...prev, [pkg.id]: "" }));
      setInlinePubTime((prev) => ({ ...prev, [pkg.id]: "" }));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeletePublishRecord = async (recordId: string) => {
    setBusyAction(`del-pub-${recordId}`);
    setError(null);
    try {
      await api.deleteAssetHubPublishRecord(recordId);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRecordPublish = async () => {
    if (!publishDialogPkg) return;
    setBusyAction("record-publish");
    setError(null);
    try {
      await api.createAssetHubPublishRecord({
        package_id: publishDialogPkg.id,
        platform: publishPlatform || publishDialogPkg.platform,
        post_url: publishPostUrl.trim() || null,
        status: "published",
      });
      setPublishDialogPkg(null);
      setPublishPostUrl("");
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  if (embedded) {
    return status ? (
      <AssetHubSettingsPanel
        status={status}
        onStatusUpdated={(next) => {
          setStatus(next);
          void loadAll();
        }}
        showOpenHubButton
      />
    ) : (
      <div className="py-12 text-center text-xs text-muted-foreground">
        {loading ? t("Loading Data Hub settings...", "正在加载数据中心设置...") : error}
      </div>
    );
  }

  const headerActions = (
    <div className="flex items-center gap-1.5">
      <Button
        size="xs"
        variant="ghost"
        onClick={() => {
          void loadAll();
          setTableVersion((v) => v + 1);
        }}
      >
        <RefreshCwIcon className="size-3.5" />
        <span className="hidden sm:inline">{t("Refresh", "刷新")}</span>
      </Button>
      {status?.enabled ? (
        <Button
          size="xs"
          variant={activeTab === "settings" ? "secondary" : "ghost"}
          onClick={() => setActiveTab("settings")}
        >
          <Settings2Icon className="size-3.5" />
          <span className="hidden sm:inline">{t("Storage & API", "存储与 API")}</span>
        </Button>
      ) : null}
    </div>
  );

  return (
    <BotvisShell section="assets" title={t("Data Hub", "数据中心")} actions={headerActions}>
      {loading && !status ? (
        <div className="py-16 text-center text-xs text-muted-foreground">
          {t("Loading Data Hub...", "正在加载数据中心...")}
        </div>
      ) : status && !status.enabled ? (
        <div className="mx-auto flex max-w-lg flex-col items-center gap-4 workspace-card p-8 text-center">
          <FolderArchiveIcon className="size-10 text-muted-foreground/60" />
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-foreground">
              {t("Data Hub is disabled", "数据中心已关闭")}
            </h2>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t(
                "Enable it to manage permanent media & office documents, session Pending Archive, content packages, and PAH-compatible browser extension API.",
                "开启后可统一管理正式资产（媒体与办公文档）、会话待归档临时产物、多平台内容包以及浏览器插件本地 API。",
              )}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              void api.updateAssetHubSettings({ enabled: true }).then((next) => {
                setStatus(next);
                setSidebarAssetHubEnabled(next.enabled);
                void loadAll();
              });
            }}
          >
            {t("Enable Data Hub", "立即开启数据中心")}
          </Button>
        </div>
      ) : status ? (
        <div className="mx-auto flex w-full min-w-0 max-w-[1600px] flex-col gap-4">
          {error ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
              {error}
            </div>
          ) : null}

          {/* KPI Summary Strip */}
          <div className="grid grid-cols-2 overflow-hidden rounded-xl border border-border/80 bg-card lg:grid-cols-4 lg:divide-x lg:divide-border/70">
            <button
              type="button"
              onClick={() => setActiveTab("staging")}
              className="cursor-pointer border-r border-b border-border/70 p-3 text-left transition-colors hover:bg-muted/35 lg:border-r-0 lg:border-b-0 lg:p-3.5"
            >
              <div className="text-xs text-muted-foreground">
                {t("Pending Archive", "待归档（临时）")}
              </div>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <span className="font-mono text-xl font-semibold tabular-nums text-foreground">
                  {stagingCount}
                </span>
                <span className="truncate text-[11px] text-amber-600 dark:text-amber-400">
                  {t(
                    `${status.stagingRetentionDays}d retention`,
                    `保留 ${status.stagingRetentionDays} 天`,
                  )}
                </span>
              </div>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("assets")}
              className="cursor-pointer border-b border-border/70 p-3 text-left transition-colors hover:bg-muted/35 lg:border-b-0 lg:p-3.5"
            >
              <div className="text-xs text-muted-foreground">{t("Saved Assets", "正式资产")}</div>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <span className="font-mono text-xl font-semibold tabular-nums text-foreground">
                  {assets.length}
                </span>
                <span className="truncate font-mono text-[11px] tabular-nums text-muted-foreground">
                  {formatBytes(status.stats?.totalMediaBytes ?? 0)}
                </span>
              </div>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("packages")}
              className="cursor-pointer border-r border-border/70 p-3 text-left transition-colors hover:bg-muted/35 lg:border-r-0 lg:p-3.5"
            >
              <div className="text-xs text-muted-foreground">{t("Content Packages", "内容包")}</div>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <span className="font-mono text-xl font-semibold tabular-nums text-foreground">
                  {packages.length}
                </span>
                <span className="truncate text-[11px] tabular-nums text-muted-foreground">
                  {packages.filter((p) => p.status === "approved").length} {t("ready", "待发")} ·{" "}
                  {packages.filter((p) => p.status === "published").length} {t("published", "已发")}
                </span>
              </div>
            </button>
            <div className="min-w-0 p-3 lg:p-3.5">
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="truncate">{t("Extension API", "插件 API")}</span>
                <Badge
                  variant={status.serverListening ? "default" : "secondary"}
                  className="shrink-0 text-[10px]"
                >
                  {status.serverListening ? t("Live", "运行中") : t("Standby", "待机")}
                </Badge>
              </div>
              <div className="mt-1 flex min-w-0 items-center justify-between gap-1.5">
                <code className="min-w-0 truncate font-mono text-[11px] text-foreground">
                  {status.localApiUrl}
                </code>
                <CopyButton value={status.localApiUrl} />
              </div>
            </div>
          </div>

          {/* Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-2.5">
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  ["tables", Table2Icon, t("Data tables", "数据表"), null],
                  ["staging", ClockIcon, t("Pending Archive", "待归档"), stagingCount],
                  ["assets", ImageIcon, t("Saved Assets", "正式资产"), assets.length],
                  ["packages", PackageIcon, t("Content Packages", "内容包"), packages.length],
                  ["distribution", SendIcon, t("Distribution", "多平台分发与复盘"), null],
                  ["projects", LayersIcon, t("Projects", "项目"), projects.length],
                  ["settings", HardDriveIcon, t("Storage & Settings", "存储与设置"), null],
                ] as const
              ).map(([id, Icon, label, count]) => (
                <Button
                  key={id}
                  type="button"
                  size="sm"
                  variant={activeTab === id ? "secondary" : "ghost"}
                  onClick={() => setActiveTab(id)}
                >
                  <Icon className="size-3.5" />
                  <span>{label}</span>
                  {count !== null && count > 0 ? (
                    <span
                      className={`ml-0.5 rounded-md px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums ${
                        id === "staging"
                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                          : "bg-muted text-muted-foreground"
                      }`}
                    >
                      {count}
                    </span>
                  ) : null}
                </Button>
              ))}
            </div>

            {activeTab === "packages" ? (
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setPkgProjectId(filterProjectId || projects[0]?.id || "");
                  setPackageDialogOpen(true);
                }}
              >
                <PlusIcon className="size-3.5" />
                <span>{t("New Package", "新建内容包")}</span>
              </Button>
            ) : activeTab === "assets" ? (
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setAssetProjectId(filterProjectId || projects[0]?.id || "");
                  setAssetDialogOpen(true);
                }}
              >
                <UploadIcon className="size-3.5" />
                <span>{t("Upload / Import Asset", "上传 / 导入素材")}</span>
              </Button>
            ) : activeTab === "projects" ? (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busyAction !== null}
                  onClick={() => void handleSyncBotvisProjects()}
                >
                  <RefreshCwIcon className="size-3.5" />
                  <span>{t("Sync Botvis Projects", "同步 Botvis 项目")}</span>
                </Button>
                <Button type="button" size="sm" onClick={() => setProjectDialogOpen(true)}>
                  <PlusIcon className="size-3.5" />
                  <span>{t("New Project", "新建项目")}</span>
                </Button>
              </div>
            ) : null}
          </div>

          {/* Global Project Filter Bar (shared across Content Packages & Saved Assets) */}
          {(activeTab === "assets" || activeTab === "packages") && projects.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border/80 bg-card/70 px-3 py-2">
              <span className="mr-1 text-[11px] font-medium text-muted-foreground">
                {t("Project:", "按项目筛选:")}
              </span>
              <button
                type="button"
                onClick={() => setFilterProjectId("")}
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs transition ${
                  filterProjectId === ""
                    ? "bg-primary font-medium text-primary-foreground shadow-xs"
                    : "bg-muted/70 text-foreground hover:bg-muted"
                }`}
              >
                <span>{t("All Projects", "全部项目")}</span>
                <span className="font-mono text-[10px] opacity-80">
                  {activeTab === "assets" ? assets.length : packages.length}
                </span>
              </button>
              {projects.map((proj) => {
                const count =
                  activeTab === "assets"
                    ? (assetCountByProject.get(proj.id) ?? 0)
                    : (packageCountByProject.get(proj.id) ?? 0);
                const selected = filterProjectId === proj.id;
                return (
                  <button
                    key={proj.id}
                    type="button"
                    onClick={() => setFilterProjectId(selected ? "" : proj.id)}
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs transition ${
                      selected
                        ? "bg-primary font-medium text-primary-foreground shadow-xs"
                        : "bg-muted/70 text-foreground hover:bg-muted"
                    }`}
                  >
                    <span className="max-w-[160px] truncate">{proj.name}</span>
                    <span className="font-mono text-[10px] opacity-80">{count}</span>
                  </button>
                );
              })}
            </div>
          ) : null}

          {activeTab === "tables" ? (
            <Suspense
              fallback={
                <div className="p-5 text-sm text-muted-foreground">
                  {t("Loading tables…", "正在加载数据表…")}
                </div>
              }
            >
              <BusinessTables
                key={tableVersion}
                call={api.callDataHub}
                renderTools={(spaces, spaceId, tableId, refresh) => (
                  <BusinessTools
                    call={api.callDataHub}
                    spaces={spaces}
                    spaceId={spaceId}
                    tableId={tableId}
                    refresh={refresh}
                    bots={bots}
                  />
                )}
                renderAssetPreview={(id, withLabel) => {
                  const asset = assets.find((a) => a.id === id);
                  if (!asset) return withLabel ? id : null;
                  const item = toAssetPreviewItem(asset);
                  return (
                    <span className="flex min-w-0 items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={asset.title}
                        className="inline-flex size-8 shrink-0 items-center justify-center overflow-hidden rounded border border-border bg-muted"
                        onClick={(event) => {
                          event.stopPropagation();
                          setLightbox({ items: [item], initialIndex: 0 });
                        }}
                      >
                        {asset.media_type === "image" || item.thumbnail_url ? (
                          <AuthenticatedImage
                            className="size-full object-cover"
                            src={item.thumbnail_url ?? item.media_url}
                            alt={asset.title}
                            fallback={<ImageIcon className="size-4" />}
                          />
                        ) : asset.media_type === "video" ? (
                          <PlayIcon className="size-4" />
                        ) : (
                          <FileTextIcon className="size-4" />
                        )}
                      </button>
                      {withLabel && <span className="max-w-36 truncate">{asset.title}</span>}
                    </span>
                  );
                }}
              />
            </Suspense>
          ) : null}

          {/* Tab: Packages (Split-Screen Preview & Inline Media Playback) */}
          {activeTab === "packages" ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      ["", t("All", "全部")],
                      ["pending_review", t("Pending", "待审核")],
                      ["approved", t("Approved", "已过审")],
                      ["published", t("Published", "已发布")],
                      ["revision_requested", t("Revision", "需修改")],
                      ["archived", t("Archived", "已归档")],
                    ] as const
                  ).map(([value, label]) => (
                    <Button
                      key={value || "all"}
                      type="button"
                      size="xs"
                      variant={filterStatus === value ? "default" : "ghost"}
                      onClick={() => setFilterStatus(value)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
                <div className="relative min-w-[180px] flex-1">
                  <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t("Search title, body, hashtags...", "搜索标题、正文、话题...")}
                    className="h-8 pl-8 text-xs"
                  />
                </div>
                <select
                  value={filterPlatform}
                  onChange={(e) => {
                    const next = e.target.value;
                    setFilterPlatform(next);
                    if (!next) setFilterPlatformPublishStatus("all");
                  }}
                  className="h-8 rounded-md border border-input bg-background px-2.5 text-xs"
                >
                  <option value="">{t("All Platforms", "全部平台")}</option>
                  {platforms.map((p) => (
                    <option key={p.slug} value={p.slug}>
                      {p.name}
                    </option>
                  ))}
                </select>
                {filterPlatform ? (
                  <select
                    value={filterPlatformPublishStatus}
                    onChange={(e) => {
                      const next = e.target.value as "all" | "unpublished" | "published";
                      setFilterPlatformPublishStatus(next);
                      if (next !== "all") setFilterStatus("");
                    }}
                    className="h-8 rounded-md border border-input bg-background px-2.5 text-xs"
                  >
                    <option value="all">{t("Any status on platform", "该平台全部状态")}</option>
                    <option value="unpublished">
                      {t("Not yet published here", "该平台未发布")}
                    </option>
                    <option value="published">{t("Published here", "该平台已发布")}</option>
                  </select>
                ) : null}
              </div>

              {filteredPackages.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border py-14 text-center text-xs text-muted-foreground">
                  {t(
                    "No content packages match the current filter. Create one here or ask AI to save a post/video into your Data Hub.",
                    "当前筛选条件下暂无内容包。你可以切换项目/状态筛选、点击右上角新建，或直接在 AI 对话里说「帮我保存到数据中心」。",
                  )}
                </div>
              ) : (
                <div className="grid gap-4 lg:grid-cols-[360px_minmax(0,1fr)]">
                  {/* Left: Package Queue List */}
                  <div className="flex max-h-[760px] flex-col gap-2 overflow-y-auto pr-1">
                    {filteredPackages.map((pkg) => {
                      const st = packageStatusLabel(pkg.status, t);
                      const isSelected = activePackage?.id === pkg.id;
                      const videoAsset = pkg.attached_assets.find((a) => a.media_type === "video");
                      const cover =
                        pkg.attached_assets.find((a) => a.role_in_package === "cover") ??
                        pkg.attached_assets.find((a) => a.media_type === "image") ??
                        videoAsset ??
                        pkg.attached_assets[0];
                      return (
                        <button
                          key={pkg.id}
                          type="button"
                          onClick={() => {
                            setSelectedPackageId(pkg.id);
                            setSelectedAttachmentKey(null);
                            setReviewFeedback("");
                          }}
                          className={`flex gap-3 rounded-xl border p-3 text-left transition ${
                            isSelected
                              ? "border-primary bg-primary/5 shadow-xs"
                              : "border-border bg-card hover:border-border/80 hover:bg-muted/40"
                          }`}
                        >
                          <div className="relative flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border/70 bg-zinc-900/90">
                            {cover && cover.media_type === "image" ? (
                              <AuthenticatedImage
                                src={api.resolveAssetHubMediaUrl(cover.r2_key)}
                                alt={cover.title}
                                className="h-full w-full object-cover"
                                fallback={<ImageIcon className="size-5 text-muted-foreground/60" />}
                              />
                            ) : cover && cover.media_type === "video" ? (
                              <AuthenticatedVideo
                                src={api.resolveAssetHubMediaUrl(cover.r2_key)}
                                muted
                                preload="metadata"
                                playsInline
                                firstFrameHint
                                className="h-full w-full object-cover"
                              />
                            ) : cover && cover.media_type === "audio" ? (
                              <MusicIcon className="size-5 text-emerald-400" />
                            ) : (
                              <PackageIcon className="size-5 text-muted-foreground/60" />
                            )}
                            {videoAsset ? (
                              <span className="absolute right-1 bottom-1 flex size-5 items-center justify-center rounded-full bg-black/75 text-white">
                                <PlayIcon className="ml-0.5 size-2.5 fill-current" />
                              </span>
                            ) : null}
                          </div>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1">
                              <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                                {platformNameBySlug.get(pkg.platform) ?? pkg.platform}
                              </Badge>
                              <Badge variant={st.variant} className="px-1.5 py-0 text-[10px]">
                                {st.label}
                              </Badge>
                            </div>
                            <div className="truncate text-xs font-semibold text-foreground">
                              {pkg.title || t("(Untitled Package)", "（无标题内容包）")}
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                              <span className="truncate">
                                {pkg.project_name ?? t("Default", "默认项目")}
                              </span>
                              <span className="shrink-0 font-mono text-[10px]">
                                {pkg.attached_assets.length} {t("files", "附件")}
                              </span>
                            </div>
                            {(() => {
                              const pubPlatforms = Array.from(
                                new Set(
                                  pkg.publish_records
                                    .filter((r) => r.status === "published")
                                    .map((r) => r.platform.trim().toLowerCase()),
                                ),
                              );
                              if (pubPlatforms.length === 0) return null;
                              return (
                                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                  {pubPlatforms.slice(0, 4).map((plat) => (
                                    <span
                                      key={plat}
                                      className="rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300"
                                    >
                                      {t("✓", "已发")} {platformNameBySlug.get(plat) ?? plat}
                                    </span>
                                  ))}
                                  {pubPlatforms.length > 4 ? (
                                    <span className="text-[10px] text-muted-foreground">
                                      +{pubPlatforms.length - 4}
                                    </span>
                                  ) : null}
                                </div>
                              );
                            })()}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Right: Live Detail Preview & Direct Media Playback */}
                  {activePackage ? (
                    <div className="flex flex-col gap-4 workspace-card p-4 sm:p-5">
                      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/70 pb-3">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant="outline" className="text-[10px]">
                              {platformNameBySlug.get(activePackage.platform) ??
                                activePackage.platform}
                            </Badge>
                            <Badge
                              variant={packageStatusLabel(activePackage.status, t).variant}
                              className="text-[10px]"
                            >
                              {packageStatusLabel(activePackage.status, t).label}
                            </Badge>
                            {activePackage.project_name ? (
                              <Badge variant="secondary" className="text-[10px]">
                                {activePackage.project_name}
                              </Badge>
                            ) : null}
                            <span className="font-mono text-[11px] text-muted-foreground">
                              v{activePackage.version} · {activePackage.id}
                            </span>
                          </div>
                          <h3 className="text-base font-semibold text-foreground">
                            {activePackage.title || t("(Untitled Package)", "（无标题内容包）")}
                          </h3>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => {
                              setPublishDialogPkg(activePackage);
                              setPublishPlatform(activePackage.platform);
                              setPublishPostUrl("");
                            }}
                          >
                            <SendIcon className="size-3" />
                            <span>{t("Mark Published", "登记发布")}</span>
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={busyAction !== null}
                            onClick={() => {
                              setBusyAction(`del-pkg-${activePackage.id}`);
                              void api
                                .deleteAssetHubPackage(activePackage.id)
                                .then(() => loadAll())
                                .finally(() => setBusyAction(null));
                            }}
                          >
                            <Trash2Icon className="size-3.5 text-muted-foreground" />
                          </Button>
                        </div>
                      </div>

                      {/* Direct Inline Media Player / Preview Stage */}
                      {activePackagePreviewItems.length > 0 ? (
                        <div className="space-y-2.5">
                          <AssetHubPreviewStage
                            item={activePackagePreviewItems[activePackageAttachmentIdx]!}
                            variant="inline"
                            onExpandLightbox={() =>
                              setLightbox({
                                items: activePackagePreviewItems,
                                initialIndex: activePackageAttachmentIdx,
                                autoPlayVideo:
                                  activePackagePreviewItems[activePackageAttachmentIdx]
                                    ?.media_type === "video",
                              })
                            }
                          />

                          {activePackagePreviewItems.length > 1 ? (
                            <div className="flex flex-wrap items-center gap-2">
                              {activePackagePreviewItems.map((att, idx) => {
                                const isCurrent = idx === activePackageAttachmentIdx;
                                return (
                                  <button
                                    key={att.id}
                                    type="button"
                                    onClick={() =>
                                      setSelectedAttachmentKey(`${activePackage.id}:${att.id}`)
                                    }
                                    className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 text-left text-xs transition ${
                                      isCurrent
                                        ? "border-primary bg-primary/10 text-foreground"
                                        : "border-border/80 bg-muted/30 text-muted-foreground hover:bg-muted/70"
                                    }`}
                                  >
                                    <div className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded bg-zinc-900">
                                      {att.media_type === "image" ? (
                                        <AuthenticatedImage
                                          src={att.media_url}
                                          alt={att.title}
                                          className="h-full w-full object-cover"
                                          fallback={
                                            <ImageIcon className="size-3.5 text-zinc-400" />
                                          }
                                        />
                                      ) : att.media_type === "video" ? (
                                        <PlayIcon className="size-3.5 fill-white text-white" />
                                      ) : att.media_type === "audio" ? (
                                        <MusicIcon className="size-3.5 text-emerald-400" />
                                      ) : (
                                        <FileTextIcon className="size-3.5 text-zinc-300" />
                                      )}
                                    </div>
                                    <div className="max-w-[160px] min-w-0">
                                      <div className="truncate text-[11px] font-medium text-foreground">
                                        {att.title}
                                      </div>
                                      <div className="text-[10px] text-muted-foreground">
                                        {att.role_label ?? getMediaFormatBadge(att)}
                                      </div>
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      ) : null}

                      {/* Full Copy & Hashtags */}
                      <div className="space-y-3 rounded-lg border border-border/70 bg-muted/20 p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-foreground">
                            {t("Copy & Captions", "成稿文案")}
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {activePackage.title ? (
                              <CopyButton
                                value={activePackage.title}
                                label={t("Copy Title", "复制标题")}
                              />
                            ) : null}
                            {activePackage.body_text ? (
                              <CopyButton
                                value={activePackage.body_text}
                                label={t("Copy Body", "复制正文")}
                              />
                            ) : null}
                            <CopyButton
                              value={[
                                activePackage.title,
                                activePackage.body_text,
                                activePackage.hashtags
                                  .map((tag) => (tag.startsWith("#") ? tag : `#${tag}`))
                                  .join(" "),
                              ]
                                .filter(Boolean)
                                .join("\n\n")}
                              label={t("Copy All", "复制全文")}
                            />
                          </div>
                        </div>
                        <div className="max-h-60 overflow-y-auto text-xs leading-relaxed whitespace-pre-wrap text-foreground">
                          {activePackage.body_text || t("No body text", "暂无正文")}
                        </div>
                        {activePackage.hashtags.length > 0 ? (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {activePackage.hashtags.map((tag) => (
                              <span
                                key={tag}
                                className="rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"
                              >
                                {tag.startsWith("#") ? tag : `#${tag}`}
                              </span>
                            ))}
                          </div>
                        ) : null}
                        {activePackage.first_comment ? (
                          <div className="rounded-md border border-border/60 bg-background/80 p-2.5 text-xs">
                            <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                              <span>{t("Pinned First Comment", "作者置顶首评")}</span>
                              <CopyButton value={activePackage.first_comment} />
                            </div>
                            <div className="whitespace-pre-wrap text-foreground">
                              {activePackage.first_comment}
                            </div>
                          </div>
                        ) : null}
                      </div>

                      {/* Review Actions (when pending review) */}
                      {activePackage.status === "pending_review" ? (
                        <div className="space-y-2.5 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3.5">
                          <div className="text-xs font-semibold text-foreground">
                            {t("Review Decision", "原稿审核")}
                          </div>
                          <Input
                            value={reviewFeedback}
                            onChange={(e) => setReviewFeedback(e.target.value)}
                            placeholder={t(
                              "Optional review notes (required when requesting revision)...",
                              "审核备注（退回修改时建议写明修改要求）...",
                            )}
                            className="h-8 text-xs"
                          />
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              size="xs"
                              disabled={busyAction !== null}
                              onClick={() => {
                                setBusyAction(`approve-${activePackage.id}`);
                                void api
                                  .reviewAssetHubPackage(
                                    activePackage.id,
                                    "approve",
                                    reviewFeedback.trim(),
                                  )
                                  .then(() => {
                                    setReviewFeedback("");
                                    return loadAll();
                                  })
                                  .finally(() => setBusyAction(null));
                              }}
                            >
                              <CheckCircle2Icon className="size-3.5" />
                              <span>{t("Approve", "审核通过")}</span>
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={busyAction !== null}
                              onClick={() => {
                                setBusyAction(`revise-${activePackage.id}`);
                                void api
                                  .reviewAssetHubPackage(
                                    activePackage.id,
                                    "revision_requested",
                                    reviewFeedback.trim() || t("Needs revision", "请按意见修改"),
                                  )
                                  .then(() => {
                                    setReviewFeedback("");
                                    return loadAll();
                                  })
                                  .finally(() => setBusyAction(null));
                              }}
                            >
                              <RotateCcwIcon className="size-3.5" />
                              <span>{t("Request Revision", "退回修改")}</span>
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={busyAction !== null}
                              onClick={() => {
                                setBusyAction(`reject-${activePackage.id}`);
                                void api
                                  .reviewAssetHubPackage(
                                    activePackage.id,
                                    "reject",
                                    reviewFeedback.trim(),
                                  )
                                  .then(() => {
                                    setReviewFeedback("");
                                    return loadAll();
                                  })
                                  .finally(() => setBusyAction(null));
                              }}
                            >
                              <XCircleIcon className="size-3.5" />
                              <span>{t("Archive", "驳回归档")}</span>
                            </Button>
                          </div>
                        </div>
                      ) : activePackage.review_feedback ? (
                        <div className="rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                          <span className="font-medium text-foreground">
                            {t("Review Note:", "审核意见:")}{" "}
                          </span>
                          {activePackage.review_feedback}
                        </div>
                      ) : null}

                      {/* Multi-Platform Distribution Matrix & Publish Records (Same video -> multiple platforms) */}
                      {(() => {
                        const publishedByPlatform = new Map<string, number>();
                        for (const rec of activePackage.publish_records) {
                          if (rec.status === "published") {
                            const key = rec.platform.trim().toLowerCase();
                            publishedByPlatform.set(key, (publishedByPlatform.get(key) ?? 0) + 1);
                          }
                        }
                        const matrixPlatforms = Array.from(
                          new Set(
                            [
                              activePackage.platform.trim().toLowerCase(),
                              ...activePackage.target_platforms.map((p) => p.trim().toLowerCase()),
                              ...publishedByPlatform.keys(),
                            ].filter(Boolean),
                          ),
                        );
                        const addablePlatforms = platforms.filter(
                          (p) => !matrixPlatforms.includes(p.slug.toLowerCase()),
                        );
                        const defaultQuickPlat =
                          matrixPlatforms.find((p) => !publishedByPlatform.has(p)) ??
                          activePackage.platform;
                        const selectedQuickPlat =
                          inlinePubPlatform[activePackage.id] ?? defaultQuickPlat;
                        return (
                          <div className="space-y-3 rounded-lg border border-border/80 bg-muted/15 p-3.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <div className="text-xs font-semibold text-foreground">
                                  {t(
                                    "Multi-Platform Distribution & Publish Records",
                                    "多平台分发与发布记录",
                                  )}
                                </div>
                                <div className="text-[11px] text-muted-foreground">
                                  {t(
                                    "Track and record publishing the same video/post across multiple platforms independently.",
                                    "同一条视频或图文可分别登记发布到多个不同平台，各平台发布状态互不影响。",
                                  )}
                                </div>
                              </div>
                              <Badge variant="secondary" className="text-[10px]">
                                {t(
                                  `${publishedByPlatform.size} / ${matrixPlatforms.length} published`,
                                  `已发 ${publishedByPlatform.size} / ${matrixPlatforms.length} 个平台`,
                                )}
                              </Badge>
                            </div>

                            {/* Target platform status matrix */}
                            <div className="flex flex-wrap items-center gap-1.5">
                              {matrixPlatforms.map((platSlug) => {
                                const isPub = publishedByPlatform.has(platSlug);
                                const platName = platformNameBySlug.get(platSlug) ?? platSlug;
                                return (
                                  <div
                                    key={platSlug}
                                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs ${
                                      isPub
                                        ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"
                                        : "border-border bg-background text-foreground"
                                    }`}
                                  >
                                    <span className="font-medium">{platName}</span>
                                    <span
                                      className={`rounded px-1 py-0.5 text-[10px] ${
                                        isPub
                                          ? "bg-emerald-600/15 text-emerald-700 dark:text-emerald-300"
                                          : "bg-muted text-muted-foreground"
                                      }`}
                                    >
                                      {isPub ? t("Published", "已发布") : t("Pending", "未发布")}
                                    </span>
                                    <button
                                      type="button"
                                      disabled={busyAction !== null}
                                      onClick={() =>
                                        void handleTogglePlatformPublished(
                                          activePackage,
                                          platSlug,
                                          !isPub,
                                        )
                                      }
                                      className="rounded px-1 py-0.5 text-[10px] text-muted-foreground underline-offset-2 hover:bg-muted hover:text-foreground hover:underline disabled:opacity-50"
                                    >
                                      {isPub
                                        ? t("Undo", "改回未发")
                                        : t("Mark Published", "标记已发")}
                                    </button>
                                  </div>
                                );
                              })}

                              {addablePlatforms.length > 0 ? (
                                <div className="inline-flex items-center gap-1">
                                  <select
                                    value={addTargetPlatformDraft[activePackage.id] ?? ""}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setAddTargetPlatformDraft((prev) => ({
                                        ...prev,
                                        [activePackage.id]: val,
                                      }));
                                      if (val) {
                                        void handleAddTargetPlatform(activePackage, val);
                                      }
                                    }}
                                    disabled={busyAction !== null}
                                    className="h-7 rounded-md border border-dashed border-input bg-background px-2 text-[11px] text-muted-foreground"
                                  >
                                    <option value="">
                                      {t("+ Add Platform", "+ 添加投放平台")}
                                    </option>
                                    {addablePlatforms.map((p) => (
                                      <option key={p.slug} value={p.slug}>
                                        {p.name}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              ) : null}
                            </div>

                            {/* Detailed publish records list */}
                            {activePackage.publish_records.length > 0 ? (
                              <div className="space-y-1.5">
                                {activePackage.publish_records.map((rec) => (
                                  <div
                                    key={rec.id}
                                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-background px-2.5 py-2 text-xs"
                                  >
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <Badge
                                        variant={
                                          rec.status === "published" ? "default" : "destructive"
                                        }
                                        className="text-[10px]"
                                      >
                                        {rec.status === "published"
                                          ? t("Published", "已发布")
                                          : rec.status === "captcha_blocked"
                                            ? t("Captcha", "验证拦截")
                                            : t("Failed", "发布失败")}
                                      </Badge>
                                      <Badge variant="outline" className="text-[10px]">
                                        {platformNameBySlug.get(rec.platform) ?? rec.platform}
                                      </Badge>
                                      {rec.post_url ? (
                                        <a
                                          href={rec.post_url}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                                        >
                                          <ExternalLinkIcon className="size-3" />
                                          <span>{t("Open Post", "查看作品")}</span>
                                        </a>
                                      ) : null}
                                    </div>
                                    <div className="flex items-center gap-2">
                                      <span className="font-mono text-[11px] text-muted-foreground">
                                        {rec.published_at.slice(0, 16).replace("T", " ")}
                                      </span>
                                      <button
                                        type="button"
                                        disabled={busyAction !== null}
                                        onClick={() => void handleDeletePublishRecord(rec.id)}
                                        className="rounded px-1.5 py-0.5 text-[11px] text-destructive hover:bg-destructive/10 disabled:opacity-50"
                                      >
                                        {t("Remove", "移除")}
                                      </button>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <div className="text-[11px] text-muted-foreground">
                                {t(
                                  "No publish records yet. Register one below or publish via the PAH browser extension.",
                                  "暂无发布记录，可在下方直接登记平台发布信息，或通过浏览器插件自动回写。",
                                )}
                              </div>
                            )}

                            {/* Inline quick register multi-platform publish form */}
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                void handleInlineRecordPublish(activePackage);
                              }}
                              className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-2.5"
                            >
                              <select
                                value={selectedQuickPlat}
                                onChange={(e) =>
                                  setInlinePubPlatform((prev) => ({
                                    ...prev,
                                    [activePackage.id]: e.target.value,
                                  }))
                                }
                                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                              >
                                {platforms.map((p) => (
                                  <option key={p.slug} value={p.slug}>
                                    {p.name}
                                  </option>
                                ))}
                              </select>
                              <input
                                type="datetime-local"
                                value={inlinePubTime[activePackage.id] ?? ""}
                                onChange={(e) =>
                                  setInlinePubTime((prev) => ({
                                    ...prev,
                                    [activePackage.id]: e.target.value,
                                  }))
                                }
                                aria-label={t("Publish time", "发布时间")}
                                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                              />
                              <Input
                                type="url"
                                value={inlinePubUrl[activePackage.id] ?? ""}
                                onChange={(e) =>
                                  setInlinePubUrl((prev) => ({
                                    ...prev,
                                    [activePackage.id]: e.target.value,
                                  }))
                                }
                                placeholder={t(
                                  "Post URL (optional, https://...)",
                                  "作品链接（选填，https://...）",
                                )}
                                className="h-8 min-w-[170px] flex-1 text-xs"
                              />
                              <Button type="submit" size="xs" disabled={busyAction !== null}>
                                <SendIcon className="size-3" />
                                <span>{t("Record Publish", "登记已发布")}</span>
                              </Button>
                            </form>
                          </div>
                        );
                      })()}
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          ) : null}

          {/* Tab: Assets (Visual Grid / List + Inline Video/Audio Playback + Lightbox) */}
          {activeTab === "assets" ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[200px] flex-1">
                  <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t(
                      "Search asset title, tags, filename...",
                      "搜索素材名称、标签、文件名...",
                    )}
                    className="h-8 pl-8 text-xs"
                  />
                </div>
                <select
                  value={filterScope}
                  onChange={(e) => setFilterScope(e.target.value as AssetHubScope | "all")}
                  className="h-8 rounded-md border border-input bg-background px-2.5 text-xs"
                >
                  <option value="all">{t("All Scopes", "全部素材")}</option>
                  <option value="project">{t("Project Assets", "项目素材")}</option>
                  <option value="public">{t("Public Library", "公共素材库")}</option>
                </select>
                <div className="flex items-center gap-1">
                  {(
                    [
                      ["", t("All", "全部")],
                      ["video", t("Video", "视频")],
                      ["image", t("Image", "图片")],
                      ["audio", t("Audio", "音频")],
                      ["document", t("Doc", "文档")],
                    ] as const
                  ).map(([val, label]) => (
                    <Button
                      key={val || "all"}
                      type="button"
                      size="xs"
                      variant={filterMediaType === val ? "default" : "ghost"}
                      onClick={() => setFilterMediaType(val)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
                <div className="flex items-center rounded-md border border-border bg-muted/30 p-0.5">
                  <button
                    type="button"
                    onClick={() => setAssetViewMode("grid")}
                    aria-label={t("Grid view", "网格视图")}
                    className={`rounded p-1 ${
                      assetViewMode === "grid"
                        ? "bg-background text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <LayoutGridIcon className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setAssetViewMode("list")}
                    aria-label={t("List view", "列表视图")}
                    className={`rounded p-1 ${
                      assetViewMode === "list"
                        ? "bg-background text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <ListIcon className="size-3.5" />
                  </button>
                </div>
              </div>

              {filteredAssets.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border py-14 text-center text-xs text-muted-foreground">
                  {t(
                    "No media assets match the current filter. Upload files, import local paths, or let AI save outputs directly to your Data Hub.",
                    "当前筛选条件下暂无素材。点击上方上传或导入本地文件，或在 AI 对话中让助手直接保存素材到数据中心。",
                  )}
                </div>
              ) : assetViewMode === "list" ? (
                <div className="overflow-hidden workspace-card">
                  <div className="divide-y divide-border/70">
                    {filteredAssets.map((asset, idx) => {
                      const mediaSrc = api.resolveAssetHubMediaUrl(asset.r2_key);
                      const isVideo = asset.media_type === "video";
                      const isAudio = asset.media_type === "audio";
                      return (
                        <div
                          key={asset.id}
                          className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-muted/35"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-3">
                            <button
                              type="button"
                              onClick={() =>
                                setLightbox({
                                  items: filteredAssetPreviewItems,
                                  initialIndex: idx,
                                  autoPlayVideo: isVideo,
                                })
                              }
                              className="relative flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border/70 bg-zinc-900"
                            >
                              {asset.media_type === "image" ? (
                                <AuthenticatedImage
                                  src={mediaSrc}
                                  alt={asset.title}
                                  className="h-full w-full object-cover"
                                  fallback={<ImageIcon className="size-5 text-zinc-400" />}
                                />
                              ) : isVideo ? (
                                <>
                                  <AuthenticatedVideo
                                    src={mediaSrc}
                                    muted
                                    preload="metadata"
                                    playsInline
                                    firstFrameHint
                                    className="h-full w-full object-cover"
                                  />
                                  <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-white">
                                    <PlayIcon className="size-4 fill-current" />
                                  </span>
                                </>
                              ) : isAudio ? (
                                <MusicIcon className="size-5 text-emerald-400" />
                              ) : (
                                <FileTextIcon className="size-5 text-zinc-300" />
                              )}
                            </button>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setLightbox({
                                      items: filteredAssetPreviewItems,
                                      initialIndex: idx,
                                      autoPlayVideo: isVideo,
                                    })
                                  }
                                  className="truncate text-left text-xs font-semibold text-foreground hover:text-primary"
                                >
                                  {asset.title}
                                </button>
                                <Badge variant="secondary" className="text-[10px]">
                                  {asset.scope === "public"
                                    ? t("Public", "公共")
                                    : (asset.project_name ?? t("Project", "项目"))}
                                </Badge>
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
                                <span>{getMediaFormatBadge(filteredAssetPreviewItems[idx]!)}</span>
                                <span>· {formatBytes(asset.file_size_bytes)}</span>
                                {asset.duration_sec ? (
                                  <span>· {formatMediaDuration(asset.duration_sec)}</span>
                                ) : null}
                                {asset.original_filename ? (
                                  <span className="truncate max-w-[240px]">
                                    · {asset.original_filename}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          </div>
                          {isAudio ? (
                            <AuthenticatedAudio
                              src={mediaSrc}
                              controls
                              preload="metadata"
                              className="h-8 w-56 max-w-full"
                            />
                          ) : null}
                          <div className="flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={() =>
                                setLightbox({
                                  items: filteredAssetPreviewItems,
                                  initialIndex: idx,
                                  autoPlayVideo: isVideo,
                                })
                              }
                            >
                              {isVideo ? (
                                <PlayIcon className="size-3" />
                              ) : (
                                <EyeIcon className="size-3" />
                              )}
                              <span>{isVideo ? t("Play", "播放") : t("Preview", "预览")}</span>
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={busyAction !== null}
                              onClick={() => {
                                setBusyAction(`del-asset-${asset.id}`);
                                void api
                                  .deleteAssetHubAsset(asset.id)
                                  .then(() => loadAll())
                                  .finally(() => setBusyAction(null));
                              }}
                            >
                              <Trash2Icon className="size-3 text-muted-foreground" />
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
                  {filteredAssets.map((asset, idx) => {
                    const mediaSrc = api.resolveAssetHubMediaUrl(asset.r2_key);
                    const isVideo = asset.media_type === "video";
                    const isAudio = asset.media_type === "audio";
                    const isInlinePlaying = inlinePlayingAssetId === asset.id;
                    return (
                      <div
                        key={asset.id}
                        className="group flex flex-col overflow-hidden workspace-card"
                      >
                        {isVideo && isInlinePlaying ? (
                          <div className="relative aspect-video w-full bg-black">
                            <AuthenticatedVideo
                              src={mediaSrc}
                              controls
                              autoPlay
                              playsInline
                              className="h-full w-full object-contain"
                            />
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              setLightbox({
                                items: filteredAssetPreviewItems,
                                initialIndex: idx,
                                autoPlayVideo: isVideo,
                              })
                            }
                            className="relative flex aspect-video w-full items-center justify-center overflow-hidden bg-zinc-900/90 text-left"
                          >
                            {asset.media_type === "image" ? (
                              <AuthenticatedImage
                                src={mediaSrc}
                                alt={asset.title}
                                className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.02]"
                                fallback={<ImageIcon className="size-8 text-zinc-400" />}
                              />
                            ) : isVideo ? (
                              <>
                                <AuthenticatedVideo
                                  src={mediaSrc}
                                  muted
                                  preload="metadata"
                                  playsInline
                                  firstFrameHint
                                  className="h-full w-full object-cover"
                                />
                                <span className="absolute inset-0 flex items-center justify-center bg-black/25 transition group-hover:bg-black/40">
                                  <span className="flex size-11 items-center justify-center rounded-full bg-black/70 text-white shadow-md ring-1 ring-white/30 transition group-hover:scale-105">
                                    <PlayIcon className="ml-0.5 size-5 fill-current" />
                                  </span>
                                </span>
                                {asset.duration_sec ? (
                                  <span className="absolute right-2 bottom-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">
                                    {formatMediaDuration(asset.duration_sec)}
                                  </span>
                                ) : null}
                              </>
                            ) : isAudio ? (
                              <div className="flex flex-col items-center gap-1.5 text-emerald-300">
                                <MusicIcon className="size-8" />
                                <span className="font-mono text-[10px] text-zinc-300">
                                  {getMediaFormatBadge(filteredAssetPreviewItems[idx]!)}
                                  {asset.duration_sec
                                    ? ` · ${formatMediaDuration(asset.duration_sec)}`
                                    : ""}
                                </span>
                              </div>
                            ) : (
                              <div className="flex flex-col items-center gap-1.5 text-zinc-300">
                                <FileTextIcon className="size-8" />
                                <span className="font-mono text-[10px] text-zinc-400">
                                  {getMediaFormatBadge(filteredAssetPreviewItems[idx]!)}
                                </span>
                              </div>
                            )}
                            <Badge
                              variant="secondary"
                              className="absolute top-2 left-2 bg-background/85 text-[10px] backdrop-blur-xs"
                            >
                              {asset.scope === "public"
                                ? t("Public", "公共")
                                : (asset.project_name ?? t("Project", "项目"))}
                            </Badge>
                            <span className="absolute top-2 right-2 rounded bg-black/65 px-1.5 py-0.5 font-mono text-[10px] text-white opacity-0 transition group-hover:opacity-100">
                              {isVideo ? t("Play", "播放") : t("Preview", "预览")}
                            </span>
                          </button>
                        )}
                        <div className="flex flex-1 flex-col justify-between gap-2 p-3">
                          <div className="space-y-1">
                            <div className="truncate text-xs font-medium text-foreground">
                              {asset.title}
                            </div>
                            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                              <span>{asset.asset_category}</span>
                              <span>{formatBytes(asset.file_size_bytes)}</span>
                            </div>
                            {(publishedPlatformsByAssetId.get(asset.id)?.length ?? 0) > 0 ? (
                              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                {publishedPlatformsByAssetId.get(asset.id)!.map((plat) => (
                                  <span
                                    key={plat}
                                    className="rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300"
                                  >
                                    {t("Published:", "已发")} {platformNameBySlug.get(plat) ?? plat}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                            {isAudio ? (
                              <audio
                                src={mediaSrc}
                                controls
                                preload="metadata"
                                className="mt-1.5 h-8 w-full"
                              />
                            ) : null}
                          </div>
                          <div className="flex items-center justify-between gap-1 border-t border-border/60 pt-2">
                            <div className="flex items-center gap-1">
                              {isVideo ? (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant={isInlinePlaying ? "secondary" : "outline"}
                                  onClick={() =>
                                    setInlinePlayingAssetId(isInlinePlaying ? null : asset.id)
                                  }
                                >
                                  <PlayIcon className="size-3" />
                                  <span>
                                    {isInlinePlaying
                                      ? t("Stop", "收起")
                                      : t("Play Here", "直接播放")}
                                  </span>
                                </Button>
                              ) : (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  onClick={() =>
                                    setLightbox({
                                      items: filteredAssetPreviewItems,
                                      initialIndex: idx,
                                    })
                                  }
                                >
                                  <EyeIcon className="size-3" />
                                  <span>{t("Preview", "在线预览")}</span>
                                </Button>
                              )}
                            </div>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={busyAction !== null}
                              onClick={() => {
                                setBusyAction(`del-asset-${asset.id}`);
                                void api
                                  .deleteAssetHubAsset(asset.id)
                                  .then(() => loadAll())
                                  .finally(() => setBusyAction(null));
                              }}
                            >
                              <Trash2Icon className="size-3 text-muted-foreground" />
                            </Button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : null}

          {/* Tab: Distribution & Operations Analytics */}
          {activeTab === "distribution" ? (
            <Suspense
              fallback={
                <div className="p-6 text-center text-xs text-muted-foreground">
                  {t("Loading distribution panel...", "正在加载多平台分发面板…")}
                </div>
              }
            >
              <DistributionDashboardPanel projects={projects} selectedProjectId={filterProjectId} />
            </Suspense>
          ) : null}

          {/* Tab: Projects */}
          {activeTab === "projects" ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {projects.length === 0 ? (
                <div className="col-span-full rounded-xl border border-dashed border-border py-14 text-center text-xs text-muted-foreground">
                  {t(
                    "No Data Hub projects yet. Create one or click 'Sync Botvis Projects' to import your local workspace projects.",
                    "暂无数据中心项目。点击「新建项目」或「同步 Botvis 项目」一键导入。",
                  )}
                </div>
              ) : (
                projects.map((proj) => (
                  <div
                    key={proj.id}
                    className="flex flex-col justify-between gap-3 workspace-card p-4"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <h4 className="truncate text-sm font-semibold text-foreground">
                          {proj.name}
                        </h4>
                        <Badge variant="outline" className="text-[10px]">
                          {proj.project_type}
                        </Badge>
                      </div>
                      <div className="font-mono text-[11px] text-muted-foreground">{proj.slug}</div>
                      {proj.description ? (
                        <p className="line-clamp-2 text-xs text-muted-foreground">
                          {proj.description}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-[11px] text-muted-foreground">
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => {
                            setFilterProjectId(proj.id);
                            setActiveTab("packages");
                          }}
                        >
                          {t("Packages", "内容包")} ({proj.package_count ?? 0})
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => {
                            setFilterProjectId(proj.id);
                            setActiveTab("assets");
                          }}
                        >
                          {t("Assets", "素材")} ({proj.asset_count ?? 0})
                        </Button>
                      </div>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={busyAction !== null}
                        onClick={() => {
                          setBusyAction(`del-proj-${proj.id}`);
                          void api
                            .deleteAssetHubProject(proj.id)
                            .then(() => loadAll())
                            .finally(() => setBusyAction(null));
                        }}
                      >
                        <Trash2Icon className="size-3 text-muted-foreground" />
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : null}

          {/* Tab: Pending Archive (Temporary Session Media & Office Documents) */}
          {activeTab === "staging" ? (
            <BotvisAssetsContent
              embedded
              lockedLifecycle="staging"
              stagingRetentionDays={status.stagingRetentionDays}
              onOpenRetentionSettings={() => setActiveTab("settings")}
              onSavedToAssets={() => void loadAll()}
            />
          ) : null}

          {/* Tab: Storage & Settings */}
          {activeTab === "settings" ? (
            <AssetHubSettingsPanel
              fullWidth
              status={status}
              onStatusUpdated={(next) => {
                setStatus(next);
                void loadAll();
              }}
            />
          ) : null}
        </div>
      ) : null}

      {/* Dialog: Create Project */}
      <Dialog open={projectDialogOpen} onOpenChange={setProjectDialogOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{t("New Data Hub Project", "新建数据中心项目")}</DialogTitle>
            <DialogDescription>
              {t(
                "Organize assets and content packages by product or brand.",
                "按产品或品牌归类素材与内容包。",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-3">
            <div className="space-y-1">
              <label className="text-xs font-medium">{t("Project Name", "项目名称")}</label>
              <Input
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder={t("e.g. Botvis Official", "例如：Botvis 官网推广")}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium">{t("Type", "类型")}</label>
                <select
                  value={projectType}
                  onChange={(e) => setProjectType(e.target.value as AssetHubProjectType)}
                  className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                >
                  <option value="website">Website</option>
                  <option value="ios_app">iOS App</option>
                  <option value="android_app">Android App</option>
                  <option value="brand_group">Brand Group</option>
                  <option value="game">Game</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">{t("Category", "分类")}</label>
                <Input
                  value={projectCategory}
                  onChange={(e) => setProjectCategory(e.target.value)}
                  placeholder={t("e.g. AI Productivity", "例如：AI 效率工具")}
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">{t("Description", "简介")}</label>
              <Textarea
                rows={3}
                value={projectDescription}
                onChange={(e) => setProjectDescription(e.target.value)}
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setProjectDialogOpen(false)}
            >
              {t("Cancel", "取消")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!projectName.trim() || busyAction !== null}
              onClick={() => void handleCreateProject()}
            >
              {t("Create", "创建")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      {/* Dialog: Upload / Import Asset */}
      <Dialog open={assetDialogOpen} onOpenChange={setAssetDialogOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{t("Upload or Import Media Asset", "上传或导入媒体素材")}</DialogTitle>
            <DialogDescription>
              {t(
                "Upload a file from disk or import an existing local file path directly into your Data Hub storage directory.",
                "可直接选择文件上传，或填入本地文件路径导入到数据中心存储目录。",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium">{t("Scope", "归属")}</label>
                <select
                  value={assetScope}
                  onChange={(e) => setAssetScope(e.target.value as AssetHubScope)}
                  className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                >
                  <option value="project">{t("Project Asset", "项目素材")}</option>
                  <option value="public">{t("Public Library", "公共素材库")}</option>
                </select>
              </div>
              {assetScope === "project" ? (
                <div className="space-y-1">
                  <label className="text-xs font-medium">{t("Project", "所属项目")}</label>
                  <select
                    value={assetProjectId}
                    onChange={(e) => setAssetProjectId(e.target.value)}
                    className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                  >
                    <option value="">{t("Default Project", "默认项目")}</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">{t("Title", "素材标题")}</label>
              <Input
                value={assetTitle}
                onChange={(e) => setAssetTitle(e.target.value)}
                placeholder={t("Auto-filled from filename if left blank", "留空默认使用文件名")}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">{t("Choose File", "选择文件上传")}</label>
              <input
                ref={fileInputRef}
                type="file"
                onChange={(e) => setAssetSelectedFile(e.target.files?.[0] ?? null)}
                className="block w-full text-xs text-muted-foreground file:mr-3 file:rounded-md file:border file:border-border file:bg-muted file:px-3 file:py-1.5 file:text-xs file:font-medium"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">
                {t(
                  "Or import from local file path (supports large videos)",
                  "或填写本地文件路径直接导入（适合大视频文件）",
                )}
              </label>
              <Input
                value={assetLocalPath}
                onChange={(e) => setAssetLocalPath(e.target.value)}
                placeholder="/Users/.../demo.mp4"
                className="font-mono text-xs"
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium">{t("Category", "分类")}</label>
                <select
                  value={assetCategory}
                  onChange={(e) => setAssetCategory(e.target.value as AssetHubAssetCategory)}
                  className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                >
                  <option value="final_creative">final_creative</option>
                  <option value="product_capture">product_capture</option>
                  <option value="brand_kit">brand_kit</option>
                  <option value="b_roll">b_roll</option>
                  <option value="bgm_sfx">bgm_sfx</option>
                  <option value="stock_image">stock_image</option>
                  <option value="document">document</option>
                  <option value="general">general</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">
                  {t("Tags (comma separated)", "标签（逗号分隔）")}
                </label>
                <Input
                  value={assetTags}
                  onChange={(e) => setAssetTags(e.target.value)}
                  placeholder="cover, launch, 9:16"
                />
              </div>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setAssetDialogOpen(false)}
            >
              {t("Cancel", "取消")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busyAction !== null || (!assetSelectedFile && !assetLocalPath.trim())}
              onClick={() => void handleSaveAsset()}
            >
              {t("Save Asset", "保存素材")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      {/* Dialog: Create Content Package */}
      <Dialog open={packageDialogOpen} onOpenChange={setPackageDialogOpen}>
        <DialogPopup className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{t("New Content Package", "新建内容包")}</DialogTitle>
            <DialogDescription>
              {t(
                "Content packages can be directly loaded and filled into creator drafts by the PAH Browser Extension.",
                "创建后的内容包可被浏览器插件直接读取并一键填入各平台草稿。",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <label className="text-xs font-medium">{t("Project", "项目")}</label>
                <select
                  value={pkgProjectId}
                  onChange={(e) => setPkgProjectId(e.target.value)}
                  className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value="">{t("Default Project", "默认项目")}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">{t("Primary Platform", "主平台")}</label>
                <select
                  value={pkgPlatform}
                  onChange={(e) => {
                    const next = e.target.value;
                    setPkgPlatform(next);
                    setPkgTargetPlatforms((prev) => (prev.includes(next) ? prev : [...prev, next]));
                  }}
                  className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  {platforms.map((p) => (
                    <option key={p.slug} value={p.slug}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">{t("Status", "初始状态")}</label>
                <select
                  value={pkgStatus}
                  onChange={(e) => setPkgStatus(e.target.value as AssetHubPackageStatus)}
                  className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value="approved">{t("Approved", "已过审")}</option>
                  <option value="pending_review">{t("Pending Review", "待审核")}</option>
                </select>
              </div>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium">
                {t(
                  "Target Distribution Platforms (multi-select)",
                  "计划分发平台（可多选，同一视频支持多平台独立登记）",
                )}
              </label>
              <div className="flex flex-wrap gap-1.5">
                {platforms.map((p) => {
                  const active = pkgTargetPlatforms.includes(p.slug) || pkgPlatform === p.slug;
                  return (
                    <button
                      key={p.slug}
                      type="button"
                      onClick={() => {
                        if (p.slug === pkgPlatform) return;
                        setPkgTargetPlatforms((prev) =>
                          prev.includes(p.slug)
                            ? prev.filter((item) => item !== p.slug)
                            : [...prev, p.slug],
                        );
                      }}
                      className={`rounded-full border px-2 py-0.5 text-[11px] transition ${
                        active
                          ? "border-primary bg-primary/10 font-medium text-primary"
                          : "border-border bg-background text-muted-foreground hover:bg-muted"
                      }`}
                    >
                      {p.name}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">{t("Title", "标题")}</label>
              <Input value={pkgTitle} onChange={(e) => setPkgTitle(e.target.value)} />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">{t("Body Text", "正文")}</label>
              <Textarea rows={4} value={pkgBody} onChange={(e) => setPkgBody(e.target.value)} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium">{t("Hashtags", "话题标签")}</label>
                <Input
                  value={pkgHashtags}
                  onChange={(e) => setPkgHashtags(e.target.value)}
                  placeholder="#AI #效率工具"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">{t("First Comment", "首评")}</label>
                <Input
                  value={pkgFirstComment}
                  onChange={(e) => setPkgFirstComment(e.target.value)}
                />
              </div>
            </div>
            {assets.length > 0 ? (
              <div className="space-y-1.5">
                <label className="text-xs font-medium">
                  {t("Attach Media Assets", "关联素材（可选）")}
                </label>
                <div className="max-h-36 space-y-1 overflow-y-auto rounded-md border border-border p-2">
                  {assets.slice(0, 30).map((asset) => {
                    const selected = pkgSelectedAssets.find((s) => s.asset_id === asset.id);
                    return (
                      <label
                        key={asset.id}
                        className="flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 text-xs hover:bg-muted/60"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <input
                            type="checkbox"
                            checked={Boolean(selected)}
                            onChange={(e) => {
                              if (e.target.checked) {
                                const defaultRole: AssetHubPackageAssetRole =
                                  asset.media_type === "image" && pkgSelectedAssets.length === 0
                                    ? "cover"
                                    : "primary_media";
                                setPkgSelectedAssets((prev) => [
                                  ...prev,
                                  { asset_id: asset.id, role_in_package: defaultRole },
                                ]);
                              } else {
                                setPkgSelectedAssets((prev) =>
                                  prev.filter((item) => item.asset_id !== asset.id),
                                );
                              }
                            }}
                          />
                          <span className="truncate">{asset.title}</span>
                          <Badge variant="outline" className="text-[10px]">
                            {asset.media_type}
                          </Badge>
                        </span>
                        {selected ? (
                          <select
                            value={selected.role_in_package}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              const role = e.target.value as AssetHubPackageAssetRole;
                              setPkgSelectedAssets((prev) =>
                                prev.map((item) =>
                                  item.asset_id === asset.id
                                    ? { ...item, role_in_package: role }
                                    : item,
                                ),
                              );
                            }}
                            className="h-6 rounded border border-input bg-background px-1 text-[10px]"
                          >
                            <option value="primary_media">primary_media</option>
                            <option value="cover">cover</option>
                            <option value="carousel_slide">carousel_slide</option>
                            <option value="attachment">attachment</option>
                          </select>
                        ) : null}
                      </label>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setPackageDialogOpen(false)}
            >
              {t("Cancel", "取消")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busyAction !== null}
              onClick={() => void handleCreatePackage()}
            >
              {t("Save Package", "保存内容包")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      {/* Dialog: Record Publish */}
      <Dialog
        open={Boolean(publishDialogPkg)}
        onOpenChange={(open) => !open && setPublishDialogPkg(null)}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{t("Record Published Post", "登记已发布记录")}</DialogTitle>
            <DialogDescription>{publishDialogPkg?.title || publishDialogPkg?.id}</DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-3">
            <div className="space-y-1">
              <label className="text-xs font-medium">{t("Platform", "发布平台")}</label>
              <select
                value={publishPlatform}
                onChange={(e) => setPublishPlatform(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs"
              >
                {platforms.map((p) => (
                  <option key={p.slug} value={p.slug}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">
                {t("Post URL (optional)", "作品链接（可选）")}
              </label>
              <Input
                value={publishPostUrl}
                onChange={(e) => setPublishPostUrl(e.target.value)}
                placeholder="https://..."
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setPublishDialogPkg(null)}
            >
              {t("Cancel", "取消")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busyAction !== null}
              onClick={() => void handleRecordPublish()}
            >
              {t("Save Record", "确认登记")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      {/* Fullscreen PAH-style Preview & Media Playback Lightbox */}
      {lightbox ? (
        <AssetHubPreviewLightbox
          items={lightbox.items}
          initialIndex={lightbox.initialIndex}
          autoPlayVideo={Boolean(lightbox.autoPlayVideo)}
          onClose={() => setLightbox(null)}
        />
      ) : null}
    </BotvisShell>
  );
}

export default function BotvisAssetHubView() {
  return <BotvisAssetHubContent embedded={false} />;
}

export function BotvisAssetHubSettingsPage() {
  return (
    <div
      className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto p-4 pb-8 sm:p-6 sm:pb-10"
      data-settings-page-scroll
    >
      <BotvisAssetHubContent embedded />
    </div>
  );
}
