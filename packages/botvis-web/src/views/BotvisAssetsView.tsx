import { BotSettingsList } from "../components/BotSettingsList.tsx";
import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  ArchiveIcon,
  BookmarkCheckIcon,
  BotIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  CloudUploadIcon,
  Columns2Icon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  FileAudioIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FileVideoIcon,
  FolderArchiveIcon,
  ImageIcon,
  LayoutGridIcon,
  MessageSquareIcon,
  MessageSquareShareIcon,
  PackageIcon,
  RefreshCwIcon,
  SearchIcon,
  SendIcon,
  Settings2Icon,
  SparklesIcon,
  StarIcon,
  Trash2Icon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import type {
  BotAssetKind,
  BotAssetLifecycle,
  BotAssetRecord,
  BotAssetStatus,
  Conversation,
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
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import type { BotRosterItem } from "../api.ts";
import {
  AuthenticatedAudio,
  AuthenticatedImage,
  AuthenticatedVideo,
} from "../components/AuthenticatedMedia.tsx";
import { BotvisBotAvatar } from "../components/BotvisBotAvatar.tsx";
import { BotvisShell } from "../components/BotvisShell.tsx";
import {
  bumpBotvisEventVersion,
  locateBotvisAssetConversation,
  quoteBotvisAssetInComposer,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisDraftConversation,
  setBotvisSettingsOpen,
  setBotvisWorkspaceMode,
  useBotvisApi,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import {
  localizeBuiltInBotDescription,
  localizeBuiltInBotRoleLabel,
  useBotvisLocale,
  useBotvisText,
} from "../i18n.ts";
import { formatLocalizedRelativeTime, formatShortTimestamp } from "../sorting.ts";
import {
  filterAssetConversations,
  filterAssetPickerBots,
  resolveConversationFilterAfterBotChange,
} from "./botvisAssets.logic.ts";

const KIND_FILTERS: ReadonlyArray<{
  readonly value: "all" | BotAssetKind;
  readonly en: string;
  readonly zh: string;
}> = [
  { value: "all", en: "All", zh: "全部类型" },
  { value: "image", en: "Images", zh: "图片" },
  { value: "video", en: "Videos", zh: "视频" },
  { value: "audio", en: "Audio", zh: "音频" },
  { value: "document", en: "Office Docs", zh: "办公文档" },
  { value: "markdown", en: "Markdown", zh: "文本/MD" },
  { value: "copy", en: "Copy", zh: "文案" },
];

const STATUS_FILTERS: ReadonlyArray<{
  readonly value: "all" | BotAssetStatus;
  readonly en: string;
  readonly zh: string;
}> = [
  { value: "all", en: "All Status", zh: "全部状态" },
  { value: "draft", en: "Draft", zh: "草稿" },
  { value: "starred", en: "Starred", zh: "已标星" },
  { value: "approved", en: "Approved", zh: "已定稿" },
];

function kindIcon(kind: BotAssetKind, mimeType?: string) {
  switch (kind) {
    case "image":
      return ImageIcon;
    case "video":
      return FileVideoIcon;
    case "audio":
      return FileAudioIcon;
    case "document": {
      const lower = (mimeType ?? "").toLowerCase();
      if (lower.includes("spreadsheet") || lower.includes("excel") || lower.includes("csv")) {
        return FileSpreadsheetIcon;
      }
      return FileTextIcon;
    }
    default:
      return FileTextIcon;
  }
}

function documentFormatLabel(asset: BotAssetRecord): string {
  const mime = asset.mimeType.toLowerCase();
  const path = (asset.localPath ?? asset.sourceUrl ?? asset.title).toLowerCase();
  if (mime.includes("pdf") || path.endsWith(".pdf")) return "PDF";
  if (mime.includes("wordprocessingml") || mime.includes("msword") || /\.docx?$/.test(path)) {
    return "Word";
  }
  if (mime.includes("spreadsheet") || mime.includes("ms-excel") || /\.xlsx?$/.test(path)) {
    return "Excel";
  }
  if (mime.includes("presentation") || mime.includes("powerpoint") || /\.pptx?$/.test(path)) {
    return "PPT";
  }
  if (mime.includes("csv") || path.endsWith(".csv")) return "CSV";
  return "DOC";
}

function formatRemainingRetention(
  expiresAt: string | null,
  t: (en: string, zh: string) => string,
): { readonly label: string; readonly urgent: boolean } | null {
  if (!expiresAt) return null;
  const ms = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(ms)) return null;
  if (ms <= 0) {
    return { label: t("Expiring soon", "即将清理"), urgent: true };
  }
  const hours = Math.ceil(ms / 3_600_000);
  if (hours <= 24) {
    return { label: t(`${hours}h left`, `剩 ${hours} 小时`), urgent: true };
  }
  const days = Math.ceil(ms / 86_400_000);
  return {
    label: t(`${days}d left`, `剩 ${days} 天`),
    urgent: days <= 2,
  };
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export interface BotvisAssetsContentProps {
  readonly embedded?: boolean | undefined;
  readonly lockedBotId?: string | null | undefined;
  readonly lockedLifecycle?: BotAssetLifecycle | undefined;
  readonly stagingRetentionDays?: number | undefined;
  readonly onOpenRetentionSettings?: (() => void) | undefined;
  readonly onSavedToAssets?: (() => void) | undefined;
  readonly bots?: ReadonlyArray<BotRosterItem> | undefined;
  readonly conversations?: ReadonlyArray<Conversation> | undefined;
}

export function BotvisAssetsContent({
  embedded = false,
  lockedBotId = null,
  lockedLifecycle,
  stagingRetentionDays,
  onOpenRetentionSettings,
  onSavedToAssets,
  bots: botsProp,
  conversations: conversationsProp,
}: BotvisAssetsContentProps) {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const store = useBotvisStore();

  const bots = botsProp ?? store.bots;
  const conversations = conversationsProp ?? store.conversations;

  const [assets, setAssets] = useState<BotAssetRecord[]>([]);
  const [lifecycleTab, setLifecycleTab] = useState<BotAssetLifecycle>(lockedLifecycle ?? "staging");
  const [fetchedRetentionDays, setFetchedRetentionDays] = useState<number | null>(null);
  const [stagingCount, setStagingCount] = useState<number>(0);
  const [savedCount, setSavedCount] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const effectiveRetentionDays = stagingRetentionDays ?? fetchedRetentionDays ?? 14;

  // Filters
  const [botFilter, setBotFilter] = useState<string>(lockedBotId ?? "all");
  const [convFilter, setConvFilter] = useState<string>("all");
  const [kindFilter, setKindFilter] = useState<"all" | BotAssetKind>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | BotAssetStatus>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [botPickerOpen, setBotPickerOpen] = useState(false);
  const [botPickerQuery, setBotPickerQuery] = useState("");
  const [convPickerOpen, setConvPickerOpen] = useState(false);
  const [convSearchQuery, setConvSearchQuery] = useState("");

  // Selection, Lightbox, Compare, Relay modals
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [previewAsset, setPreviewAsset] = useState<BotAssetRecord | null>(null);
  const [relayAsset, setRelayAsset] = useState<BotAssetRecord | null>(null);
  const [relayTargetBotId, setRelayTargetBotId] = useState<string>("");
  const [relayPrompt, setRelayPrompt] = useState<string>("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const effectiveBotId = lockedBotId ?? (botFilter === "all" ? undefined : botFilter);
  const effectiveLifecycle: BotAssetLifecycle = lockedLifecycle ?? lifecycleTab;

  const loadAssets = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [items, counterItems, hubStatus] = await Promise.all([
        api.listAssets({
          botId: effectiveBotId,
          conversationId: convFilter === "all" ? undefined : convFilter,
          kind: kindFilter === "all" ? undefined : kindFilter,
          status: statusFilter === "all" ? undefined : statusFilter,
          lifecycle: effectiveLifecycle,
          q: searchQuery.trim() || undefined,
          limit: 200,
        }),
        lockedLifecycle
          ? Promise.resolve<BotAssetRecord[] | null>(null)
          : api.listAssets({
              botId: effectiveBotId,
              lifecycle: "all",
              limit: 500,
            }),
        stagingRetentionDays === undefined
          ? api.getAssetHubStatus().catch(() => null)
          : Promise.resolve(null),
      ]);
      setAssets(items);
      if (hubStatus?.stagingRetentionDays) {
        setFetchedRetentionDays(hubStatus.stagingRetentionDays);
      }
      if (counterItems) {
        let nextStaging = 0;
        let nextSaved = 0;
        for (const item of counterItems) {
          if (item.lifecycle === "staging") nextStaging += 1;
          else nextSaved += 1;
        }
        setStagingCount(nextStaging);
        setSavedCount(nextSaved);
      } else if (effectiveLifecycle === "staging") {
        setStagingCount(items.length);
      } else {
        setSavedCount(items.length);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [
    api,
    effectiveBotId,
    convFilter,
    kindFilter,
    statusFilter,
    effectiveLifecycle,
    lockedLifecycle,
    stagingRetentionDays,
    searchQuery,
  ]);

  useBotvisRefreshEffect(loadAssets);

  const botNameById = useMemo(() => new Map(bots.map((b) => [b.id, b.name] as const)), [bots]);
  const botById = useMemo(() => new Map(bots.map((b) => [b.id, b] as const)), [bots]);

  const activeFilterBot = useMemo(
    () => (botFilter === "all" ? null : (botById.get(botFilter) ?? null)),
    [botById, botFilter],
  );

  const filteredPickerBots = useMemo(
    () => filterAssetPickerBots(bots, botPickerQuery, locale),
    [bots, botPickerQuery, locale],
  );

  const conversationFilterResult = useMemo(
    () =>
      filterAssetConversations({
        conversations,
        botId: effectiveBotId,
        query: convSearchQuery,
        selectedConversationId: convFilter,
        botNameById,
      }),
    [conversations, effectiveBotId, convSearchQuery, convFilter, botNameById],
  );

  const handleSelectBotFilter = (nextBotFilter: string) => {
    setBotFilter(nextBotFilter);
    setConvFilter((prev) =>
      resolveConversationFilterAfterBotChange(
        prev,
        nextBotFilter === "all" ? undefined : nextBotFilter,
        conversations,
      ),
    );
    setBotPickerOpen(false);
    setBotPickerQuery("");
  };

  const handleSelectConversationFilter = (nextConversationId: string) => {
    setConvFilter(nextConversationId);
    setConvPickerOpen(false);
    setConvSearchQuery("");
  };

  const renderConversationOption = (conv: Conversation) => {
    const isSelected = convFilter === conv.id;
    const convBotName = !effectiveBotId && conv.botId ? botNameById.get(conv.botId) : undefined;
    const convTime = formatLocalizedRelativeTime(conv.lastMessageAt ?? conv.updatedAt, locale);
    return (
      <button
        key={conv.id}
        type="button"
        onClick={() => handleSelectConversationFilter(conv.id)}
        className={`flex w-full cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors ${
          isSelected ? "bg-accent" : "hover:bg-accent/60"
        }`}
      >
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium text-foreground">{conv.title}</div>
          {convBotName || convTime ? (
            <div className="mt-0.5 flex items-center gap-1.5 truncate text-[10.5px] text-muted-foreground">
              {convBotName ? <span className="truncate">{convBotName}</span> : null}
              {convBotName && convTime ? <span>·</span> : null}
              {convTime ? <span className="shrink-0">{convTime}</span> : null}
            </div>
          ) : null}
        </div>
        {isSelected ? <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-primary" /> : null}
      </button>
    );
  };

  const compareAssets = useMemo(
    () =>
      compareIds
        .map((id) => assets.find((a) => a.id === id))
        .filter((a): a is BotAssetRecord => Boolean(a)),
    [compareIds, assets],
  );

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleCompare = (asset: BotAssetRecord) => {
    if (asset.kind !== "image") return;
    setCompareIds((prev) => {
      if (prev.includes(asset.id)) {
        return prev.filter((id) => id !== asset.id);
      }
      const next = [...prev.slice(-1), asset.id];
      if (next.length === 2) {
        setCompareOpen(true);
      }
      return next;
    });
  };

  const handleSaveToAssets = async (asset: BotAssetRecord) => {
    setBusyId(asset.id);
    setError(null);
    setNotice(null);
    try {
      const updated = await api.saveAssetToPermanent(asset.id);
      setAssets((prev) =>
        effectiveLifecycle === "staging"
          ? prev.filter((a) => a.id !== updated.id)
          : prev.map((a) => (a.id === updated.id ? updated : a)),
      );
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(asset.id);
        return next;
      });
      if (previewAsset?.id === updated.id) {
        setPreviewAsset(effectiveLifecycle === "staging" ? null : updated);
      }
      setStagingCount((c) => Math.max(0, c - 1));
      setSavedCount((c) => c + 1);
      setNotice(
        t(
          `Saved "${updated.title}" to permanent Assets.`,
          `已将「${updated.title}」永久保存到正式资产。`,
        ),
      );
      bumpBotvisEventVersion();
      onSavedToAssets?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDemoteToStaging = async (asset: BotAssetRecord) => {
    setBusyId(asset.id);
    setError(null);
    setNotice(null);
    try {
      const updated = await api.updateAsset(asset.id, { lifecycle: "staging" });
      setAssets((prev) =>
        effectiveLifecycle === "saved"
          ? prev.filter((a) => a.id !== updated.id)
          : prev.map((a) => (a.id === updated.id ? updated : a)),
      );
      if (previewAsset?.id === updated.id) {
        setPreviewAsset(effectiveLifecycle === "saved" ? null : updated);
      }
      setSavedCount((c) => Math.max(0, c - 1));
      setStagingCount((c) => c + 1);
      setNotice(
        t(
          `Moved "${updated.title}" back to Pending Archive (${effectiveRetentionDays} days).`,
          `已将「${updated.title}」移回待归档（保留 ${effectiveRetentionDays} 天）。`,
        ),
      );
      bumpBotvisEventVersion();
      onSavedToAssets?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleBatchSaveToAssets = async () => {
    if (selectedIds.size === 0) return;
    setBusyId("batch-save");
    setError(null);
    setNotice(null);
    try {
      const res = await api.batchSaveAssets([...selectedIds]);
      const savedSet = new Set(res.assets.map((a) => a.id));
      setAssets((prev) =>
        effectiveLifecycle === "staging" ? prev.filter((a) => !savedSet.has(a.id)) : prev,
      );
      setSelectedIds(new Set());
      setStagingCount((c) => Math.max(0, c - res.savedCount));
      setSavedCount((c) => c + res.savedCount);
      setNotice(
        t(
          `Saved ${res.savedCount} items to permanent Assets.`,
          `已将 ${res.savedCount} 项永久保存到正式资产。`,
        ),
      );
      bumpBotvisEventVersion();
      onSavedToAssets?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handlePurgeStaging = async () => {
    setBusyId("purge-staging");
    setError(null);
    setNotice(null);
    try {
      const res = await api.purgeStagingAssets({
        mode: "all",
        botId: effectiveBotId,
      });
      setAssets([]);
      setSelectedIds(new Set());
      setStagingCount(0);
      setNotice(
        res.purgedCount > 0
          ? t(
              `Cleared ${res.purgedCount} pending items.`,
              `已清空 ${res.purgedCount} 项待归档内容。`,
            )
          : t("Pending Archive is already empty.", "待归档为空，无需清理。"),
      );
      bumpBotvisEventVersion();
      onSavedToAssets?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleStatusChange = async (asset: BotAssetRecord, nextStatus: BotAssetStatus) => {
    setBusyId(asset.id);
    try {
      const updated = await api.updateAsset(asset.id, { status: nextStatus });
      if (effectiveLifecycle === "staging" && updated.lifecycle === "saved") {
        setAssets((prev) => prev.filter((a) => a.id !== updated.id));
        if (previewAsset?.id === updated.id) setPreviewAsset(null);
        setStagingCount((c) => Math.max(0, c - 1));
        setSavedCount((c) => c + 1);
        setNotice(
          t(
            `Promoted "${updated.title}" to permanent Assets.`,
            `已自动将「${updated.title}」晋升并保存到正式资产。`,
          ),
        );
        onSavedToAssets?.();
      } else {
        setAssets((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
        if (previewAsset?.id === updated.id) setPreviewAsset(updated);
      }
      bumpBotvisEventVersion();
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (asset: BotAssetRecord) => {
    setBusyId(asset.id);
    try {
      await api.deleteAsset(asset.id);
      setAssets((prev) => prev.filter((a) => a.id !== asset.id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(asset.id);
        return next;
      });
      if (previewAsset?.id === asset.id) setPreviewAsset(null);
      if (asset.lifecycle === "staging") setStagingCount((c) => Math.max(0, c - 1));
      else setSavedCount((c) => Math.max(0, c - 1));
      bumpBotvisEventVersion();
      onSavedToAssets?.();
    } finally {
      setBusyId(null);
    }
  };

  const handleBatchDownload = async () => {
    if (selectedIds.size === 0) return;
    setBusyId("batch-download");
    setNotice(null);
    try {
      const blob = await api.downloadAssetsBundle([...selectedIds]);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `botvis-assets-${selectedIds.size}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice(
        t(
          `Downloaded ZIP bundle (${selectedIds.size} assets).`,
          `已打包下载 ${selectedIds.size} 个资产。`,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleLocateSource = (asset: BotAssetRecord) => {
    const targetBotId = asset.botId ?? bots[0]?.id ?? null;
    if (!targetBotId) return;
    locateBotvisAssetConversation({
      botId: targetBotId,
      conversationId: asset.conversationId,
      messageId: asset.messageId,
      assetId: asset.id,
      assetTitle: asset.title,
    });
    if (!embedded) {
      void navigate({ to: "/$", params: { _splat: "botvis" } });
    }
  };

  const handleQuoteAndRefine = (asset: BotAssetRecord) => {
    const targetBotId = asset.botId ?? bots[0]?.id ?? null;
    if (!targetBotId) return;
    const draftPrompt = [
      `[引用资产 #${asset.id} · ${asset.title}]`,
      ...(asset.localPath ? [`路径：${asset.localPath}`] : []),
      ...(asset.sourceUrl ? [`链接：${asset.sourceUrl}`] : []),
      `请基于该资产进行二次精修微调（parentAssetId: ${asset.id}）：`,
    ].join("\n");
    quoteBotvisAssetInComposer({
      botId: targetBotId,
      conversationId: asset.conversationId,
      assetId: asset.id,
      draftText: draftPrompt,
    });
    if (!embedded) {
      void navigate({ to: "/$", params: { _splat: "botvis" } });
    }
  };

  const handleConfirmRelay = async () => {
    if (!relayAsset || !relayTargetBotId) return;
    setBusyId(`relay-${relayAsset.id}`);
    setNotice(null);
    try {
      const result = await api.relayAssetToBot(relayAsset.id, {
        targetBotId: relayTargetBotId,
        prompt: relayPrompt.trim() || undefined,
      });
      setRelayAsset(null);
      setRelayPrompt("");
      selectBotvisBot(result.targetBotId);
      setBotvisDraftConversation(result.targetBotId, false);
      selectBotvisConversation(result.targetBotId, result.conversation.id);
      setBotvisSettingsOpen(false);
      setBotvisWorkspaceMode("bot");
      if (!embedded) {
        void navigate({ to: "/$", params: { _splat: "botvis" } });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleFeishuSync = async (asset: BotAssetRecord) => {
    setBusyId(`feishu-${asset.id}`);
    try {
      const updated = await api.requestAssetFeishuSync(asset.id);
      setAssets((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
      setNotice(
        updated.feishuSync.note ??
          t("Queued for Feishu sync.", "已标记飞书同步（预留入口已就绪）。"),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className={
        embedded
          ? "flex min-w-0 flex-col gap-4"
          : "mx-auto flex w-full max-w-[1360px] flex-col gap-4 p-4 sm:p-5"
      }
    >
      {/* Lifecycle Switcher when not locked by parent */}
      {!lockedLifecycle ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 pb-3">
          <div className="inline-flex items-center gap-1 rounded-lg bg-muted/60 p-1">
            <button
              type="button"
              onClick={() => {
                setLifecycleTab("staging");
                setSelectedIds(new Set());
              }}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                lifecycleTab === "staging"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <ClockIcon className="size-3.5" />
              <span>{t("Pending Archive", "待归档")}</span>
              <span className="font-mono text-[10px] opacity-75">{stagingCount}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setLifecycleTab("saved");
                setSelectedIds(new Set());
              }}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                lifecycleTab === "saved"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <FolderArchiveIcon className="size-3.5" />
              <span>{t("Saved Assets", "正式资产")}</span>
              <span className="font-mono text-[10px] opacity-75">{savedCount}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {compareAssets.length > 0 ? (
              <Button
                size="xs"
                variant="outline"
                disabled={compareAssets.length < 2}
                onClick={() => setCompareOpen(true)}
              >
                <Columns2Icon className="size-3.5" />
                <span>
                  {t(`Compare (${compareAssets.length}/2)`, `并排对比 (${compareAssets.length}/2)`)}
                </span>
              </Button>
            ) : null}

            {selectedIds.size > 0 && effectiveLifecycle === "staging" ? (
              <Button
                size="xs"
                disabled={busyId === "batch-save"}
                onClick={() => void handleBatchSaveToAssets()}
              >
                <BookmarkCheckIcon className="size-3.5" />
                <span>
                  {t(
                    `Save to Assets (${selectedIds.size})`,
                    `批量保存到资产 (${selectedIds.size})`,
                  )}
                </span>
              </Button>
            ) : null}

            {selectedIds.size > 0 ? (
              <Button
                size="xs"
                variant={effectiveLifecycle === "staging" ? "outline" : "default"}
                disabled={busyId === "batch-download"}
                onClick={() => void handleBatchDownload()}
              >
                <PackageIcon className="size-3.5" />
                <span>
                  {t(`Download ZIP (${selectedIds.size})`, `批量打包下载 (${selectedIds.size})`)}
                </span>
              </Button>
            ) : null}

            <Button
              size="xs"
              variant="outline"
              disabled={loading}
              onClick={() => void loadAssets()}
            >
              <RefreshCwIcon className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>{t("Refresh", "刷新")}</span>
            </Button>
          </div>
        </div>
      ) : null}

      {/* Staging Retention Policy Strip */}
      {effectiveLifecycle === "staging" ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/8 px-3.5 py-2.5 text-xs">
          <div className="flex min-w-0 items-center gap-2 text-foreground">
            <ClockIcon className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <p className="leading-relaxed">
              {t(
                `Session media (images, videos, audio) and office documents (Word, PDF, Excel, PPT) stay in Pending Archive for ${effectiveRetentionDays} days before auto-cleanup (or when the source session is compacted). Click "Save to Assets" to keep permanently.`,
                `会话产生的图片、视频、音频及 Word/PDF/Excel/PPT 办公文档默认在「待归档」暂存 ${effectiveRetentionDays} 天，到期或会话压缩时自动清理；点击「保存到资产」即可永久保留。`,
              )}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {selectedIds.size > 0 ? (
              <Button
                size="xs"
                disabled={busyId === "batch-save"}
                onClick={() => void handleBatchSaveToAssets()}
              >
                <BookmarkCheckIcon className="size-3.5" />
                <span>
                  {t(
                    `Save to Assets (${selectedIds.size})`,
                    `批量保存到资产 (${selectedIds.size})`,
                  )}
                </span>
              </Button>
            ) : null}
            {selectedIds.size > 0 ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busyId === "batch-download"}
                onClick={() => void handleBatchDownload()}
              >
                <PackageIcon className="size-3.5" />
                <span>{t(`ZIP (${selectedIds.size})`, `打包下载 (${selectedIds.size})`)}</span>
              </Button>
            ) : null}
            {compareAssets.length > 0 ? (
              <Button
                size="xs"
                variant="outline"
                disabled={compareAssets.length < 2}
                onClick={() => setCompareOpen(true)}
              >
                <Columns2Icon className="size-3.5" />
                <span>
                  {t(`Compare (${compareAssets.length}/2)`, `并排对比 (${compareAssets.length}/2)`)}
                </span>
              </Button>
            ) : null}
            {onOpenRetentionSettings ? (
              <Button size="xs" variant="outline" onClick={onOpenRetentionSettings}>
                <Settings2Icon className="size-3.5" />
                <span>
                  {t(
                    `Retention: ${effectiveRetentionDays}d`,
                    `保留天数: ${effectiveRetentionDays} 天`,
                  )}
                </span>
              </Button>
            ) : null}
            {assets.length > 0 ? (
              <Button
                size="xs"
                variant="ghost"
                className="text-muted-foreground hover:text-destructive"
                disabled={busyId === "purge-staging"}
                onClick={() => void handlePurgeStaging()}
              >
                <Trash2Icon className="size-3.5" />
                <span>{t("Clear All", "清空待归档")}</span>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Multi-dimensional Filter Bar */}
      <div className="flex flex-wrap items-center gap-2 workspace-card p-3">
        <div className="relative min-w-[180px] flex-1">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            size="sm"
            className="pl-8"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t("Search title, tags, model...", "搜索标题、标签、模型...")}
          />
        </div>

        {!lockedBotId ? (
          <button
            type="button"
            onClick={() => setBotPickerOpen(true)}
            data-botvis-assets-bot-filter=""
            className="inline-flex h-8 max-w-44 cursor-pointer items-center gap-1.5 rounded-lg border border-input bg-background px-2.5 text-xs text-foreground shadow-xs/5 transition-colors hover:bg-accent/50 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/24 focus-visible:outline-none sm:h-7 dark:bg-input/32"
          >
            {activeFilterBot ? (
              <BotvisBotAvatar
                avatar={activeFilterBot.avatar}
                botId={activeFilterBot.id}
                state="idle"
                size={18}
                decorative
                className="shrink-0"
              />
            ) : (
              <BotIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="min-w-0 truncate font-medium">
              {botFilter === "all"
                ? t("All AI Apps", "全部 AI 应用")
                : (activeFilterBot?.name ?? botNameById.get(botFilter) ?? botFilter)}
            </span>
            <ChevronDownIcon className="ml-auto size-3.5 shrink-0 opacity-70" />
          </button>
        ) : null}

        <Popover
          open={convPickerOpen}
          onOpenChange={(open) => {
            setConvPickerOpen(open);
            if (!open) setConvSearchQuery("");
          }}
        >
          <PopoverTrigger
            data-botvis-assets-conversation-filter=""
            className="inline-flex h-8 max-w-52 min-w-36 cursor-pointer items-center gap-1.5 rounded-lg border border-input bg-background px-2.5 text-xs text-foreground shadow-xs/5 transition-colors hover:bg-accent/50 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/24 focus-visible:outline-none sm:h-7 dark:bg-input/32"
          >
            <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-left">
              {convFilter === "all"
                ? t("All Conversations", "全部会话")
                : (conversationFilterResult.selectedConversation?.title ?? convFilter)}
            </span>
            <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
          </PopoverTrigger>
          <PopoverPopup align="start" padding="none" className="w-80 overflow-hidden sm:w-96">
            <div className="border-b border-border/70 p-2">
              <div className="relative">
                <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  size="sm"
                  autoFocus
                  className="pr-7 pl-8"
                  value={convSearchQuery}
                  onChange={(e) => setConvSearchQuery(e.target.value)}
                  placeholder={t("Search conversations...", "搜索会话名称...")}
                />
                {convSearchQuery ? (
                  <button
                    type="button"
                    onClick={() => setConvSearchQuery("")}
                    aria-label={t("Clear search", "清空搜索")}
                    className="absolute top-1/2 right-2 z-10 -translate-y-1/2 cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <XIcon className="size-3" />
                  </button>
                ) : null}
              </div>
            </div>

            <div className="max-h-88 overflow-y-auto p-1.5">
              {conversationFilterResult.mode === "recent" ? (
                <>
                  <button
                    type="button"
                    onClick={() => handleSelectConversationFilter("all")}
                    className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                      convFilter === "all"
                        ? "bg-accent font-medium text-foreground"
                        : "text-foreground hover:bg-accent/60"
                    }`}
                  >
                    <span className="truncate">{t("All Conversations", "全部会话")}</span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      <span className="font-mono text-[10.5px] text-muted-foreground">
                        {conversationFilterResult.totalCount}
                      </span>
                      {convFilter === "all" ? (
                        <CheckIcon className="size-3.5 text-primary" />
                      ) : null}
                    </span>
                  </button>

                  {conversationFilterResult.selectedOutsideRecent ? (
                    <div className="mt-1.5 border-t border-border/60 pt-1.5">
                      <div className="px-2 pb-1 text-[10.5px] font-medium text-muted-foreground">
                        {t("Selected", "当前已选")}
                      </div>
                      {renderConversationOption(conversationFilterResult.selectedOutsideRecent)}
                    </div>
                  ) : null}

                  <div className="mt-1.5 border-t border-border/60 pt-1.5">
                    <div className="flex items-center justify-between px-2 pb-1 text-[10.5px] font-medium text-muted-foreground">
                      <span>{t("Recent conversations", "最近会话")}</span>
                      {conversationFilterResult.items.length > 0 ? (
                        <span className="font-mono">
                          {t(
                            `Latest ${conversationFilterResult.items.length}`,
                            `最近 ${conversationFilterResult.items.length} 个`,
                          )}
                        </span>
                      ) : null}
                    </div>
                    {conversationFilterResult.items.length === 0 ? (
                      <div className="px-2 py-4 text-center text-xs text-muted-foreground">
                        {t("No conversations yet", "暂无会话")}
                      </div>
                    ) : (
                      <div className="space-y-0.5">
                        {conversationFilterResult.items.map(renderConversationOption)}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div>
                  <div className="flex items-center justify-between px-2 pb-1 text-[10.5px] font-medium text-muted-foreground">
                    <span>
                      {t(
                        `${conversationFilterResult.totalMatchedCount} matches`,
                        `找到 ${conversationFilterResult.totalMatchedCount} 个会话`,
                      )}
                    </span>
                    {convFilter !== "all" ? (
                      <button
                        type="button"
                        onClick={() => handleSelectConversationFilter("all")}
                        className="cursor-pointer text-primary hover:underline"
                      >
                        {t("All Conversations", "重置全部")}
                      </button>
                    ) : null}
                  </div>
                  {conversationFilterResult.items.length === 0 ? (
                    <div className="px-2 py-6 text-center text-xs text-muted-foreground">
                      {t("No matching conversations", "未找到匹配的会话")}
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      {conversationFilterResult.items.map(renderConversationOption)}
                    </div>
                  )}
                </div>
              )}
            </div>

            {conversationFilterResult.hiddenCount > 0 ? (
              <div className="border-t border-border/70 bg-muted/30 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                {conversationFilterResult.mode === "recent"
                  ? t(
                      `Showing ${conversationFilterResult.items.length} recent (${conversationFilterResult.hiddenCount} older hidden). Type above to search.`,
                      `仅显示最近 ${conversationFilterResult.items.length} 个（另有 ${conversationFilterResult.hiddenCount} 个历史会话），输入关键词即可搜索`,
                    )
                  : t(
                      `Showing first ${conversationFilterResult.items.length} of ${conversationFilterResult.totalMatchedCount}. Refine keywords to narrow down.`,
                      `仅展示前 ${conversationFilterResult.items.length} 条匹配结果，可继续输入缩小范围`,
                    )}
              </div>
            ) : null}
          </PopoverPopup>
        </Popover>

        <div className="flex flex-wrap items-center gap-1">
          {KIND_FILTERS.map((item) => (
            <button
              key={item.value}
              type="button"
              onClick={() => setKindFilter(item.value)}
              className={`cursor-pointer rounded-md px-2 py-1 text-xs transition-colors ${
                kindFilter === item.value
                  ? "bg-primary font-medium text-primary-foreground"
                  : "bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              {t(item.en, item.zh)}
            </button>
          ))}
        </div>

        {effectiveLifecycle === "saved" ? (
          <div className="flex flex-wrap items-center gap-1 border-l border-border pl-2">
            {STATUS_FILTERS.map((item) => (
              <button
                key={item.value}
                type="button"
                onClick={() => setStatusFilter(item.value)}
                className={`cursor-pointer rounded-md px-2 py-1 text-xs transition-colors ${
                  statusFilter === item.value
                    ? "bg-accent font-medium text-foreground"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                }`}
              >
                {t(item.en, item.zh)}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {error ? (
        <div className="rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground">
          {error}
        </div>
      ) : null}

      {notice ? (
        <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-foreground">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="cursor-pointer">
            <XIcon className="size-3.5" />
          </button>
        </div>
      ) : null}

      {/* Asset Grid */}
      {loading && assets.length === 0 ? (
        <div className="py-16 text-center text-xs text-muted-foreground">
          {t("Loading assets...", "正在加载资产...")}
        </div>
      ) : assets.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-card/50 py-16 text-center">
          {effectiveLifecycle === "staging" ? (
            <ArchiveIcon className="size-8 text-muted-foreground/50" />
          ) : (
            <SparklesIcon className="size-8 text-muted-foreground/50" />
          )}
          <div className="text-sm font-medium text-foreground">
            {effectiveLifecycle === "staging"
              ? t("Pending Archive is empty", "待归档暂无内容")
              : t("No saved assets yet", "暂无正式资产")}
          </div>
          <p className="max-w-md text-xs text-muted-foreground">
            {effectiveLifecycle === "staging"
              ? t(
                  `Images, videos, audio, and Word/PDF/Excel/PPT files generated in chats will automatically appear here for ${effectiveRetentionDays} days. Ordinary chat replies will not clutter this list.`,
                  `对话中产生的图片、视频、音频和 Word/PDF/Excel/PPT 文件会自动暂存在这里（默认保留 ${effectiveRetentionDays} 天）；普通文字结论回复不会自动堆积进来。`,
                )
              : t(
                  'Click "Save to Assets" on items in Pending Archive or directly inside any chat to keep them permanently here.',
                  "在「待归档」或对话界面中点击「保存到资产」，即可将重要文件永久沉淀到这里。",
                )}
          </p>
        </div>
      ) : (
        <BotSettingsList
          items={assets}
          key={JSON.stringify([
            effectiveBotId,
            effectiveLifecycle,
            convFilter,
            kindFilter,
            statusFilter,
            searchQuery,
          ])}
          className={
            embedded
              ? "grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-4"
              : "grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
          }
        >
          {(asset) => {
            const Icon = kindIcon(asset.kind, asset.mimeType);
            const isSelected = selectedIds.has(asset.id);
            const isCompared = compareIds.includes(asset.id);
            const mediaSrc = asset.localPath
              ? api.assetContentUrl(asset.id)
              : (asset.sourceUrl ?? null);
            const remaining =
              asset.lifecycle === "staging" ? formatRemainingRetention(asset.expiresAt, t) : null;
            const sizeLabel = formatByteSize(asset.byteSize);

            return (
              <div
                key={asset.id}
                className={`flex flex-col overflow-hidden rounded-xl border bg-card transition-colors ${
                  isSelected ? "border-primary ring-1 ring-primary/40" : "border-border"
                }`}
              >
                {/* Preview Surface */}
                <div className="relative flex h-44 items-center justify-center overflow-hidden bg-muted/40">
                  <label className="absolute top-2 left-2 z-10 inline-flex cursor-pointer items-center gap-1 rounded bg-background/85 px-1.5 py-0.5 text-[10px] backdrop-blur-xs">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleSelect(asset.id)}
                      aria-label={t("Select asset", "选择资产")}
                    />
                    <span>
                      {asset.kind === "document" ? documentFormatLabel(asset) : asset.kind}
                    </span>
                  </label>

                  <div className="absolute top-2 right-2 z-10 flex items-center gap-1">
                    {asset.lifecycle === "staging" ? (
                      <Badge variant={remaining?.urgent ? "destructive" : "warning"} size="sm">
                        <ClockIcon className="mr-0.5 size-2.5" />
                        {remaining ? remaining.label : t("Pending", "待归档")}
                      </Badge>
                    ) : asset.status === "approved" ? (
                      <Badge variant="success" size="sm">
                        {t("Approved", "已定稿")}
                      </Badge>
                    ) : asset.status === "starred" ? (
                      <Badge variant="warning" size="sm">
                        {t("Starred", "标星")}
                      </Badge>
                    ) : (
                      <Badge variant="secondary" size="sm">
                        {t("Saved", "永久保留")}
                      </Badge>
                    )}
                  </div>

                  {asset.kind === "image" && mediaSrc ? (
                    <button
                      type="button"
                      onClick={() => setPreviewAsset(asset)}
                      className="flex size-full cursor-pointer items-center justify-center"
                    >
                      <AuthenticatedImage
                        src={mediaSrc}
                        alt={asset.title}
                        className="size-full object-cover"
                        loading="lazy"
                        fallback={
                          <div className="flex flex-col items-center justify-center gap-1.5 p-4 text-center text-muted-foreground">
                            <ImageIcon className="size-7 opacity-60" />
                            <span className="max-w-44 truncate text-[11px]">{asset.title}</span>
                          </div>
                        }
                      />
                    </button>
                  ) : asset.kind === "video" && mediaSrc ? (
                    <AuthenticatedVideo
                      src={mediaSrc}
                      controls
                      playsInline
                      firstFrameHint
                      className="size-full bg-black object-contain"
                      preload="metadata"
                    />
                  ) : asset.kind === "audio" && mediaSrc ? (
                    <div className="flex w-full flex-col items-center gap-2 px-4">
                      <FileAudioIcon className="size-8 text-primary/70" />
                      <AuthenticatedAudio src={mediaSrc} controls className="w-full" />
                    </div>
                  ) : asset.kind === "document" ? (
                    <button
                      type="button"
                      onClick={() => setPreviewAsset(asset)}
                      className="flex size-full cursor-pointer flex-col items-center justify-center gap-2 p-4 text-center hover:bg-muted/60"
                    >
                      <div className="flex size-12 items-center justify-center rounded-xl border border-border bg-background shadow-2xs">
                        <Icon className="size-6 text-primary/80" />
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] font-medium text-foreground">
                        <span>{documentFormatLabel(asset)}</span>
                        {sizeLabel ? (
                          <span className="font-mono text-muted-foreground">· {sizeLabel}</span>
                        ) : null}
                      </div>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setPreviewAsset(asset)}
                      className="flex size-full cursor-pointer flex-col justify-start p-4 pt-9 text-left hover:bg-muted/60"
                    >
                      <Icon className="mb-1.5 size-4 text-muted-foreground" />
                      <p className="line-clamp-5 wrap-anywhere whitespace-pre-wrap text-[11px] leading-relaxed text-muted-foreground">
                        {asset.contentText ?? asset.previewText ?? asset.title}
                      </p>
                    </button>
                  )}
                </div>

                {/* Metadata & Actions */}
                <div className="flex flex-1 flex-col gap-2 p-3">
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-foreground">
                      {asset.title}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                      <span>
                        {asset.botId ? (botNameById.get(asset.botId) ?? asset.botId) : "Botvis"}
                      </span>
                      {typeof asset.metadata?.modelDisplayName === "string" &&
                      asset.metadata.modelDisplayName.trim() ? (
                        <span>· {asset.metadata.modelDisplayName.trim()}</span>
                      ) : asset.modelCode ? (
                        <span>· {asset.modelCode}</span>
                      ) : null}
                      {typeof asset.metadata?.chargedCredits === "number" &&
                      asset.metadata.chargedCredits > 0 ? (
                        <span className="font-mono text-foreground/80">
                          · {asset.metadata.chargedCredits} {t("cr", "积分")}
                        </span>
                      ) : null}
                      {typeof asset.metadata?.pricingNotice === "string" &&
                      asset.metadata.pricingNotice.trim() ? (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1 text-[10px] text-amber-700 dark:text-amber-300">
                                <AlertTriangleIcon className="size-2.5" />
                                {t("Official Fallback", "官方兜底")}
                              </span>
                            }
                          />
                          <TooltipPopup>{asset.metadata.pricingNotice.trim()}</TooltipPopup>
                        </Tooltip>
                      ) : null}
                      {sizeLabel ? <span>· {sizeLabel}</span> : null}
                      {asset.parentAssetId ? (
                        <span className="text-primary">· {t("Refined", "二创血缘")}</span>
                      ) : null}
                      <span>· {formatShortTimestamp(asset.createdAt)}</span>
                    </div>
                  </div>

                  {/* Primary Save-to-Assets Action for Staging Items */}
                  {asset.lifecycle === "staging" ? (
                    <Button
                      size="xs"
                      className="w-full"
                      disabled={busyId === asset.id}
                      onClick={() => void handleSaveToAssets(asset)}
                    >
                      <BookmarkCheckIcon className="size-3.5" />
                      <span>{t("Save to Assets", "保存到资产")}</span>
                    </Button>
                  ) : null}

                  {/* Quick State Bar */}
                  <div className="mt-auto flex flex-wrap items-center gap-1 border-t border-border/60 pt-2">
                    <Button
                      size="xs"
                      variant={asset.status === "starred" ? "secondary" : "ghost"}
                      disabled={busyId === asset.id}
                      onClick={() =>
                        void handleStatusChange(
                          asset,
                          asset.status === "starred" ? "draft" : "starred",
                        )
                      }
                      aria-label={t("Star", "标星")}
                    >
                      <StarIcon className="size-3" />
                    </Button>
                    <Button
                      size="xs"
                      variant={asset.status === "approved" ? "secondary" : "ghost"}
                      disabled={busyId === asset.id}
                      onClick={() =>
                        void handleStatusChange(
                          asset,
                          asset.status === "approved" ? "draft" : "approved",
                        )
                      }
                      aria-label={t("Approve final", "定稿")}
                    >
                      <CheckCircle2Icon className="size-3" />
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => setPreviewAsset(asset)}
                      aria-label={t("Preview", "预览")}
                    >
                      <EyeIcon className="size-3" />
                    </Button>
                    {asset.kind === "image" ? (
                      <Button
                        size="xs"
                        variant={isCompared ? "secondary" : "ghost"}
                        onClick={() => toggleCompare(asset)}
                        aria-label={t("Compare side by side", "加入并排对比")}
                      >
                        <Columns2Icon className="size-3" />
                      </Button>
                    ) : null}
                    <a
                      href={api.assetContentUrl(asset.id, true)}
                      download
                      className="inline-flex h-6 items-center rounded px-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                      aria-label={t("Download", "下载")}
                    >
                      <DownloadIcon className="size-3" />
                    </a>
                    {asset.lifecycle === "saved" ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busyId === asset.id}
                        onClick={() => void handleDemoteToStaging(asset)}
                        aria-label={t("Move back to Pending Archive", "移回待归档")}
                      >
                        <Undo2Icon className="size-3" />
                      </Button>
                    ) : null}
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busyId === `feishu-${asset.id}`}
                      onClick={() => void handleFeishuSync(asset)}
                      aria-label={
                        asset.feishuSync.status === "pending"
                          ? t("Queued for Feishu sync", "飞书同步已排队")
                          : t("Sync to Feishu (reserved)", "同步飞书（预留入口）")
                      }
                    >
                      <CloudUploadIcon className="size-3" />
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="ml-auto text-muted-foreground hover:text-destructive"
                      disabled={busyId === asset.id}
                      onClick={() => void handleDelete(asset)}
                      aria-label={t("Delete", "删除")}
                    >
                      <Trash2Icon className="size-3" />
                    </Button>
                  </div>

                  {/* Lineage & Cross-Bot Relay Bar */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {asset.conversationId ? (
                      <Button
                        size="xs"
                        variant="outline"
                        className="flex-1 text-[11px]"
                        onClick={() => handleLocateSource(asset)}
                      >
                        <MessageSquareShareIcon className="size-3" />
                        <span>{t("Locate Chat", "定位原对话")}</span>
                      </Button>
                    ) : null}
                    <Button
                      size="xs"
                      variant="outline"
                      className="flex-1 text-[11px]"
                      onClick={() => handleQuoteAndRefine(asset)}
                    >
                      <SparklesIcon className="size-3" />
                      <span>{t("Refine", "引用微调")}</span>
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      className="flex-1 text-[11px]"
                      onClick={() => {
                        setRelayAsset(asset);
                        const defaultTarget =
                          bots.find((b) => b.id !== asset.botId)?.id ?? bots[0]?.id ?? "";
                        setRelayTargetBotId(defaultTarget);
                        setRelayPrompt("");
                      }}
                    >
                      <SendIcon className="size-3" />
                      <span>{t("Relay Bot", "发给其他 Bot")}</span>
                    </Button>
                  </div>
                </div>
              </div>
            );
          }}
        </BotSettingsList>
      )}

      {/* Bot Filter Picker Dialog */}
      {!lockedBotId ? (
        <Dialog
          open={botPickerOpen}
          onOpenChange={(open) => {
            setBotPickerOpen(open);
            if (!open) setBotPickerQuery("");
          }}
        >
          <DialogPopup className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>{t("Select Bot", "选择 Bot")}</DialogTitle>
              <DialogDescription>
                {t(
                  "Quickly locate a Bot by icon and name to filter its assets, or switch back to all Bots.",
                  "通过图标与名称快速定位要筛选的 Bot，或切换回全部 Bot。",
                )}
              </DialogDescription>
            </DialogHeader>
            <DialogPanel className="space-y-3">
              <div className="relative">
                <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  size="sm"
                  autoFocus
                  className="pr-8 pl-8"
                  value={botPickerQuery}
                  onChange={(e) => setBotPickerQuery(e.target.value)}
                  placeholder={t("Search Bots by name or role...", "搜索 Bot 名称或职责...")}
                />
                {botPickerQuery ? (
                  <button
                    type="button"
                    onClick={() => setBotPickerQuery("")}
                    aria-label={t("Clear search", "清空搜索")}
                    className="absolute top-1/2 right-2 z-10 -translate-y-1/2 cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                ) : null}
              </div>

              {filteredPickerBots.length === 0 && botPickerQuery.trim() !== "" ? (
                <div className="rounded-xl border border-dashed border-border py-10 text-center text-xs text-muted-foreground">
                  {t("No matching Bots found.", "未找到匹配的 Bot。")}
                </div>
              ) : (
                <div className="grid max-h-[54vh] grid-cols-2 gap-2.5 overflow-y-auto pr-0.5 sm:grid-cols-3">
                  {botPickerQuery.trim() === "" ? (
                    <button
                      type="button"
                      onClick={() => handleSelectBotFilter("all")}
                      className={`flex cursor-pointer items-center gap-3 rounded-xl border p-3 text-left transition-all ${
                        botFilter === "all"
                          ? "border-primary bg-primary/8 ring-1 ring-primary/25"
                          : "border-border bg-card hover:border-border/80 hover:bg-accent/50"
                      }`}
                    >
                      <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border/70 bg-muted/60 text-foreground">
                        <LayoutGridIcon className="size-4.5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold text-foreground">
                          {t("All AI Apps", "全部 AI 应用")}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                          {t(`${bots.length} Bots`, `共 ${bots.length} 个 Bot`)}
                        </div>
                      </div>
                      {botFilter === "all" ? (
                        <CheckIcon className="size-3.5 shrink-0 text-primary" />
                      ) : null}
                    </button>
                  ) : null}

                  {filteredPickerBots.map((bot) => {
                    const isSelected = botFilter === bot.id;
                    const roleSubtitle =
                      localizeBuiltInBotRoleLabel(bot.customRoleLabel, locale) ??
                      localizeBuiltInBotDescription(bot.description, locale);
                    return (
                      <button
                        key={bot.id}
                        type="button"
                        onClick={() => handleSelectBotFilter(bot.id)}
                        className={`flex cursor-pointer items-center gap-3 rounded-xl border p-3 text-left transition-all ${
                          isSelected
                            ? "border-primary bg-primary/8 ring-1 ring-primary/25"
                            : "border-border bg-card hover:border-border/80 hover:bg-accent/50"
                        }`}
                      >
                        <BotvisBotAvatar
                          avatar={bot.avatar}
                          botId={bot.id}
                          state="idle"
                          size={36}
                          active={isSelected}
                          decorative
                          className="shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-semibold text-foreground">
                            {bot.name}
                          </div>
                          {roleSubtitle ? (
                            <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                              {roleSubtitle}
                            </div>
                          ) : !bot.enabled ? (
                            <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                              {t("Disabled", "已停用")}
                            </div>
                          ) : null}
                        </div>
                        {isSelected ? (
                          <CheckIcon className="size-3.5 shrink-0 text-primary" />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              )}
            </DialogPanel>
            <DialogFooter>
              {botFilter !== "all" ? (
                <Button size="sm" variant="outline" onClick={() => handleSelectBotFilter("all")}>
                  {t("Show All AI Apps", "切换回全部 AI 应用")}
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" onClick={() => setBotPickerOpen(false)}>
                {t("Close", "关闭")}
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}

      {/* Lightbox / Document / Markdown Reader Dialog */}
      <Dialog open={previewAsset !== null} onOpenChange={(open) => !open && setPreviewAsset(null)}>
        <DialogPopup className="max-w-4xl">
          {previewAsset ? (
            <>
              <DialogHeader>
                <DialogTitle>{previewAsset.title}</DialogTitle>
                <DialogDescription>
                  {previewAsset.lifecycle === "staging"
                    ? t(
                        `Pending Archive · ${formatRemainingRetention(previewAsset.expiresAt, t)?.label ?? "Temporary"}`,
                        `待归档 · ${formatRemainingRetention(previewAsset.expiresAt, t)?.label ?? "临时暂存"}`,
                      )
                    : t("Saved Permanently", "已永久保存")}
                  {" · "}
                  {previewAsset.kind === "document"
                    ? documentFormatLabel(previewAsset)
                    : previewAsset.kind}
                  {" · "}
                  {previewAsset.mimeType}
                  {typeof previewAsset.metadata?.modelDisplayName === "string" &&
                  previewAsset.metadata.modelDisplayName.trim()
                    ? ` · ${previewAsset.metadata.modelDisplayName.trim()}`
                    : previewAsset.modelCode
                      ? ` · ${previewAsset.modelCode}`
                      : ""}
                  {typeof previewAsset.metadata?.chargedCredits === "number" &&
                  previewAsset.metadata.chargedCredits > 0
                    ? ` · ${t(`${previewAsset.metadata.chargedCredits} credits`, `消耗 ${previewAsset.metadata.chargedCredits} 积分`)}`
                    : ""}
                </DialogDescription>
                {typeof previewAsset.metadata?.pricingNotice === "string" &&
                previewAsset.metadata.pricingNotice.trim() ? (
                  <div className="mt-1.5 flex items-start gap-1.5 rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
                    <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
                    <span>{previewAsset.metadata.pricingNotice.trim()}</span>
                  </div>
                ) : null}
              </DialogHeader>
              <DialogPanel className="max-h-[65vh] overflow-y-auto scrollbar-gutter-both">
                {previewAsset.kind === "image" ? (
                  <AuthenticatedImage
                    src={
                      previewAsset.localPath
                        ? api.assetContentUrl(previewAsset.id)
                        : (previewAsset.sourceUrl ?? "")
                    }
                    alt={previewAsset.title}
                    className="mx-auto max-h-[58vh] rounded-lg object-contain"
                    fallback={
                      <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-border bg-muted/35 py-12 text-center text-muted-foreground">
                        <ImageIcon className="size-8 opacity-60" />
                        <span className="text-xs">
                          {t(
                            "Preview unavailable. Download to view locally.",
                            "暂无法在线预览，请下载查看。",
                          )}
                        </span>
                      </div>
                    }
                  />
                ) : previewAsset.kind === "video" ? (
                  <AuthenticatedVideo
                    src={
                      previewAsset.localPath
                        ? api.assetContentUrl(previewAsset.id)
                        : (previewAsset.sourceUrl ?? "")
                    }
                    controls
                    playsInline
                    firstFrameHint
                    className="mx-auto max-h-[58vh] w-full rounded-lg bg-black"
                  />
                ) : previewAsset.kind === "audio" ? (
                  <AuthenticatedAudio
                    src={
                      previewAsset.localPath
                        ? api.assetContentUrl(previewAsset.id)
                        : (previewAsset.sourceUrl ?? "")
                    }
                    controls
                    className="w-full"
                  />
                ) : previewAsset.kind === "document" &&
                  previewAsset.mimeType.toLowerCase().includes("pdf") &&
                  (previewAsset.localPath || previewAsset.sourceUrl) ? (
                  <iframe
                    src={
                      previewAsset.localPath
                        ? api.assetContentUrl(previewAsset.id)
                        : (previewAsset.sourceUrl ?? "")
                    }
                    title={previewAsset.title}
                    sandbox="allow-same-origin"
                    className="h-[58vh] w-full rounded-lg border border-border"
                  />
                ) : previewAsset.kind === "document" ? (
                  <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-border bg-muted/35 py-12 text-center">
                    <FileTextIcon className="size-10 text-primary/70" />
                    <div className="space-y-1">
                      <div className="text-sm font-medium text-foreground">
                        {previewAsset.title}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {documentFormatLabel(previewAsset)} · {previewAsset.mimeType}
                        {formatByteSize(previewAsset.byteSize)
                          ? ` · ${formatByteSize(previewAsset.byteSize)}`
                          : ""}
                      </div>
                    </div>
                  </div>
                ) : (
                  <pre className="whitespace-pre-wrap wrap-anywhere rounded-lg border border-border bg-muted/40 p-4 font-sans text-xs leading-relaxed text-foreground">
                    {previewAsset.contentText ?? previewAsset.previewText ?? ""}
                  </pre>
                )}
              </DialogPanel>
              <DialogFooter>
                {previewAsset.lifecycle === "staging" ? (
                  <Button
                    size="sm"
                    disabled={busyId === previewAsset.id}
                    onClick={() => void handleSaveToAssets(previewAsset)}
                  >
                    <BookmarkCheckIcon className="size-3.5" />
                    <span>{t("Save to Assets", "保存到资产")}</span>
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busyId === previewAsset.id}
                    onClick={() => void handleDemoteToStaging(previewAsset)}
                  >
                    <Undo2Icon className="size-3.5" />
                    <span>{t("Move to Pending Archive", "移回待归档")}</span>
                  </Button>
                )}
                {previewAsset.contentText ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      void navigator.clipboard?.writeText(previewAsset.contentText ?? "");
                      setNotice(t("Copied content to clipboard.", "已复制文案内容到剪贴板。"));
                    }}
                  >
                    <CopyIcon className="size-3.5" />
                    <span>{t("Copy Text", "复制全文")}</span>
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => handleQuoteAndRefine(previewAsset)}
                >
                  <SparklesIcon className="size-3.5" />
                  <span>{t("Quote & Refine", "引用并二次调整")}</span>
                </Button>
                <a
                  href={api.assetContentUrl(previewAsset.id, true)}
                  download
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground"
                >
                  <DownloadIcon className="size-3.5" />
                  <span>{t("Download", "下载")}</span>
                </a>
              </DialogFooter>
            </>
          ) : null}
        </DialogPopup>
      </Dialog>

      {/* Side-by-Side Image Compare Dialog */}
      <Dialog open={compareOpen && compareAssets.length >= 2} onOpenChange={setCompareOpen}>
        <DialogPopup className="max-w-5xl">
          <DialogHeader>
            <DialogTitle>{t("Side-by-Side Image Comparison", "图片并排对比")}</DialogTitle>
            <DialogDescription>
              {t(
                "Compare two generated images and approve the winning variant.",
                "对比两张视觉成品，一键定稿胜出版本。",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-4 sm:grid-cols-2">
              {compareAssets.slice(0, 2).map((item) => (
                <div key={item.id} className="space-y-2 rounded-xl border border-border p-3">
                  <AuthenticatedImage
                    src={item.localPath ? api.assetContentUrl(item.id) : (item.sourceUrl ?? "")}
                    alt={item.title}
                    className="h-72 w-full rounded-lg bg-muted/30 object-contain"
                    fallback={
                      <div className="flex h-72 w-full items-center justify-center rounded-lg bg-muted/30 text-muted-foreground">
                        <ImageIcon className="size-8 opacity-60" />
                      </div>
                    }
                  />
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-foreground">
                        {item.title}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {item.modelCode ?? item.kind}
                      </div>
                    </div>
                    <Button
                      size="xs"
                      variant={item.status === "approved" ? "secondary" : "default"}
                      onClick={() => void handleStatusChange(item, "approved")}
                    >
                      <CheckCircle2Icon className="size-3" />
                      <span>{t("Approve", "定稿选它")}</span>
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setCompareIds([]);
                setCompareOpen(false);
              }}
            >
              {t("Clear Compare", "清空对比")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      {/* Cross-Bot Relay Dialog */}
      <Dialog open={relayAsset !== null} onOpenChange={(open) => !open && setRelayAsset(null)}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("Relay Asset to Another Bot", "跨 Bot 接力发送资产")}</DialogTitle>
            <DialogDescription>
              {t(
                "Send this asset (for example, a hero product image) to another Bot (such as the E-Commerce Short Video Bot) to continue production with lineage preserved.",
                "将该资产（例如商品视觉主图）接力发送给其他专职 Bot（如带货音视频加工 Bot），保留血缘并继续下游加工。",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-3">
            <div className="grid gap-1">
              <label className="text-xs font-medium text-foreground">
                {t("Target Bot", "目标 Bot")}
              </label>
              <Select value={relayTargetBotId} onValueChange={(v) => setRelayTargetBotId(v ?? "")}>
                <SelectTrigger size="sm">
                  <SelectValue>
                    {botNameById.get(relayTargetBotId) ?? t("Choose Bot", "选择接收 Bot")}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="start">
                  {bots.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <div className="grid gap-1">
              <label className="text-xs font-medium text-foreground">
                {t("Handoff Instruction (optional)", "接力指令（可选）")}
              </label>
              <Textarea
                rows={5}
                value={relayPrompt}
                onChange={(e) => setRelayPrompt(e.target.value)}
                placeholder={t(
                  "e.g. Turn this product hero image into a 5-second 1080p showcase short video with a 15s script.",
                  "例如：基于这张商品主图生成一段 5 秒 1080p 展示短视频，并配一段 15 秒带货口播脚本。",
                )}
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button size="sm" variant="ghost" onClick={() => setRelayAsset(null)}>
              {t("Cancel", "取消")}
            </Button>
            <Button
              size="sm"
              disabled={!relayTargetBotId || busyId !== null}
              onClick={() => void handleConfirmRelay()}
            >
              <SendIcon className="size-3.5" />
              <span>{t("Send & Open Target Bot", "发送并跳转到目标 Bot")}</span>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}

export default function BotvisAssetsView() {
  const t = useBotvisText();
  return (
    <BotvisShell section="assets" title={t("Data Hub", "数据中心")}>
      <BotvisAssetsContent />
    </BotvisShell>
  );
}
