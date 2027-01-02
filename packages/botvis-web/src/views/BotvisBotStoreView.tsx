import { botvisPublishingModels } from "@t3tools/shared/botModel";
import { useEnvironmentProviders } from "~/state/environments";
import { EMPTY_SERVER_PROVIDERS } from "~/state/server";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import {
  ArrowRightIcon,
  ArrowUpCircleIcon,
  BarChart3Icon,
  BoxesIcon,
  CheckCircle2Icon,
  CheckIcon,
  CloudIcon,
  CloudUploadIcon,
  Code2Icon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  EyeIcon,
  FolderUpIcon,
  GlobeIcon,
  LockIcon,
  MessageSquarePlusIcon,
  PlayCircleIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  SparklesIcon,
  StoreIcon,
  Trash2Icon,
  UnlinkIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import type {
  BotPackLockRecord,
  BotPackSmokeTestResult,
  BotPackUninstallPlan,
  BotPackUpdatePlan,
  BotTemplate,
  BotvisAccountState,
  BotvisCapabilityConfigMap,
  CloudBotStoreListing,
  LocalBotStoreLink,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

import { parseBotStoreInstallDeepLink } from "../botStoreDeepLink.ts";
import { canAccessDeveloperCenter } from "@t3tools/client-runtime/developer-center";
import { AppTelemetryPrivacyCard } from "../components/AppTelemetryPrivacyCard.tsx";
import { BotvisBotAvatar } from "../components/BotvisBotAvatar.tsx";
import { BotvisShell } from "../components/BotvisShell.tsx";
import {
  filterStoreCatalogItems,
  getPendingStoreUpdates,
  syncStoreUpdates,
} from "@t3tools/client-runtime/bot-store";
import {
  bumpBotvisEventVersion,
  openBotvisAppDiagnosticModal,
  openBotvisWelcomeOnboarding,
  quoteBotvisAssetInComposer,
  selectBotvisBot,
  setBotvisDraftConversation,
  setBotvisSettingsOpen,
  setBotvisWorkspaceMode,
  useBotvisApi,
  useBotvisEnvironment,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import {
  BotPackExportPublishModal,
  BotPackSmokeTestModal,
  BotPackUninstallModal,
  BotPackUpdateMergeModal,
} from "./BotPackModals.tsx";
import { DataModelPicker, type DataApproval } from "./DataModelPicker.tsx";
import { BotStoreDetailPageView } from "./BotStoreDetailPageView.tsx";
import {
  type BotStoreDeployOptions,
  buildBotPackInstallPayload,
  canDirectApplyBotPackUpdate,
  isBotStoreAuthRequiredError,
  requiresBotvisAccountLoginForStoreInstall,
  resolveStoreItemInstallState,
} from "./botStoreInstall.logic.ts";
import {
  type StoreCategoryFilter,
  cloudListingToBotTemplate,
  formatStoreLocalesLabel,
  matchesStoreLocale,
} from "./botStoreCatalog.logic.ts";
import { type BotStorePromptMode, buildBotStoreAssistantPrompt } from "./botStorePrompts.logic.ts";
import {
  type StorePublisherFilter,
  partitionExportableBots,
  resolveListingReviewDisplay,
  resolveStorePublishCapability,
  resolveTemplateProtectionMode,
  resolveTemplatePublisherType,
} from "./botStoreRoles.logic.ts";

const CAPABILITY_META: Readonly<
  Record<string, { readonly en: string; readonly zh: string; readonly descZh: string }>
> = {
  "image.generate": {
    en: "Image Gen",
    zh: "官方生图",
    descZh: "商品主图、场景图、详情首屏视觉生成（支持官方积分或 BYOK）",
  },
  "video.generate": {
    en: "Video Gen",
    zh: "官方生视频",
    descZh: "商品图转带货短视频、质感展示镜头生成（支持官方积分或 BYOK）",
  },
  "video.parse": {
    en: "Video Parse",
    zh: "抖音/YT解析",
    descZh: "爆款视频链接解析、逐字稿与镜头节奏拆解",
  },
  "audio.vocal_separate": {
    en: "Vocal Separate",
    zh: "人声分离",
    descZh: "口播干声与背景音乐一键分离提取",
  },
  "model.standard": {
    en: "Copy & LLM",
    zh: "文案推理",
    descZh: "高转化卖点提炼、结构化方案与代码/任务推理",
  },
  "ecommerce.white_background": {
    en: "White BG",
    zh: "电商白底图",
    descZh: "商品一键去背景换纯白底图，适配主图规范",
  },
  "ecommerce.pose_change": {
    en: "Pose Change",
    zh: "模特换姿",
    descZh: "商品穿戴与模特姿势多角度生成",
  },
  "audio.tts": {
    en: "Voiceover TTS",
    zh: "旁白配音",
    descZh: "中英文旁白配音合成与人声节奏校准",
  },
};

function PublishDialog({ children }: { children: ReactNode }) {
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      data-bot-store-publish-dialog=""
    >
      {children}
    </div>,
    document.body,
  );
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    botStoreTemplateId?: string;
  }
}

function BotvisBotStoreContent({
  selectedTemplateId,
  onBack,
  onDeepLink,
}: {
  readonly selectedTemplateId: string | null;
  readonly onBack: () => void;
  readonly onDeepLink: (id: string) => void;
}) {
  const api = useBotvisApi();
  const environmentId = useBotvisEnvironmentId();
  const navigate = useNavigate();
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const { bots } = useBotvisStore();

  const [cloudListings, setCloudListings] = useState<CloudBotStoreListing[]>([]);
  const [localStoreLinks, setLocalStoreLinks] = useState<LocalBotStoreLink[]>([]);
  const [cloudStoreError, setCloudStoreError] = useState<string | null>(null);
  const [accountState, setAccountState] = useState<BotvisAccountState | null>(null);
  const [accountLoaded, setAccountLoaded] = useState(false);
  const [capabilityConfigs, setCapabilityConfigs] = useState<BotvisCapabilityConfigMap | null>(
    null,
  );
  const [pendingAutoInstallSlug, setPendingAutoInstallSlug] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [category, setCategory] = useState<StoreCategoryFilter>("all");
  const [publisherFilter, setPublisherFilter] = useState<StorePublisherFilter>("all");
  const [localeScope, setLocaleScope] = useState<"current" | "all">("current");
  const [updatesOnly, setUpdatesOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [failedInstallListingId, setFailedInstallListingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const openTemplate = (id: string) => {
    void navigate({ to: ".", search: true, state: { botStoreTemplateId: id } });
  };
  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  const environment = useBotvisEnvironment();
  const providers = useEnvironmentProviders();
  const serverProviders =
    (environment && providers.get(environment.environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const publishingModels = useMemo(
    () => botvisPublishingModels(serverProviders),
    [serverProviders],
  );
  const [selectedModel, setSelectedModel] = useState("");
  const recommendedModelHint = publishingModels.has(selectedModel) ? selectedModel : "";
  const [publishPromptMode, setPublishPromptMode] = useState<BotStorePromptMode>("publish");
  const [publishLocalePreset, setPublishLocalePreset] = useState<"zh" | "zh_en" | "en">("zh_en");
  const [selectedPromptBotIds, setSelectedPromptBotIds] = useState<string[]>([]);
  const [selectedUpdateSlug, setSelectedUpdateSlug] = useState<string>("");
  const [promptCopied, setPromptCopied] = useState(false);

  // B1-B7: Installed Packs, 3-Way Update Merge, Smoke Test, Clean Uninstall, .botpack Export/Import, Deep Link
  const [installedPacks, setInstalledPacks] = useState<BotPackLockRecord[]>([]);
  const [installedExpanded, setInstalledExpanded] = useState(false);
  const [failedPosterIds, setFailedPosterIds] = useState<ReadonlySet<string>>(() => new Set());
  const markPosterFailed = useCallback((id: string) => {
    setFailedPosterIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);
  const [exportWizardOpen, setExportWizardOpen] = useState(false);
  const [activeUpdateModal, setActiveUpdateModal] = useState<{
    readonly pack: BotPackLockRecord;
    readonly plan: BotPackUpdatePlan;
  } | null>(null);
  const [activeSmokeModal, setActiveSmokeModal] = useState<{
    readonly packName: string;
    readonly result: BotPackSmokeTestResult;
  } | null>(null);
  const [activeUninstallPlan, setActiveUninstallPlan] = useState<BotPackUninstallPlan | null>(null);
  const [packBusyId, setPackBusyId] = useState<string | null>(null);
  const importFileRef = useRef<HTMLInputElement | null>(null);
  const deepLinkOpenedRef = useRef<string | null>(null);

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cloudRes, accountRes, routingRes, packsRes] = await Promise.all([
        api.listCloudBotStoreListings?.().catch(() => null) ?? Promise.resolve(null),
        api.getAccountState?.().catch(() => null) ?? Promise.resolve(null),
        api.getCapabilitiesConfig?.().catch(() => null) ?? Promise.resolve(null),
        api.listInstalledBotPacks?.().catch(() => null) ?? Promise.resolve(null),
      ]);
      setInstalledPacks(packsRes ?? []);
      if (environmentId && cloudRes && packsRes)
        syncStoreUpdates(environmentId, cloudRes, packsRes);
      if (cloudRes) {
        setCloudListings(cloudRes.items ?? []);
        setLocalStoreLinks(cloudRes.localLinks ?? []);
        setCloudStoreError(cloudRes.remoteError ?? null);
      }
      if (accountRes) setAccountState(accountRes);
      setAccountLoaded(true);
      if (routingRes) setCapabilityConfigs(routingRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [api, environmentId]);

  useBotvisRefreshEffect(loadTemplates);

  // B7: Automatically resolve botvis://store/install/<slug> or ?install=<slug> deep link
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- handles external deep-link install parameters on route entry
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleDeepLink = (force = false) => {
      const parsed = parseBotStoreInstallDeepLink({
        href: window.location.href,
        search: window.location.search,
        hash: window.location.hash,
      });
      if (!parsed) return;
      const key = `${parsed.slug}:${parsed.autoInstall ? "auto" : "view"}`;
      if (!force && deepLinkOpenedRef.current === key) return;
      deepLinkOpenedRef.current = key;
      if (parsed.autoInstall) {
        setPendingAutoInstallSlug(parsed.slug);
      }
      const existingCloud = cloudListings.find((item) => item.slug === parsed.slug);
      if (existingCloud) {
        onDeepLink(`cloud:${existingCloud.slug}`);
        return;
      }
      if (typeof api.getCloudBotStoreListing === "function") {
        void api
          .getCloudBotStoreListing(parsed.slug)
          .then((res) => {
            setCloudListings((prev) =>
              prev.some((x) => x.slug === res.listing.slug) ? prev : [res.listing, ...prev],
            );
            onDeepLink(`cloud:${res.listing.slug}`);
          })
          .catch((err) => {
            setPendingAutoInstallSlug(null);
            setError(
              err instanceof Error
                ? err.message
                : t(
                    `Failed to load Bot Pack "${parsed.slug}"`,
                    `无法加载 Bot Pack「${parsed.slug}」`,
                  ),
            );
          });
      }
    };
    const onHashChange = () => handleDeepLink(true);
    handleDeepLink(false);
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [api, cloudListings, onDeepLink, t]);

  type ImportPreview = Awaited<ReturnType<typeof api.previewImportBotPack>>;
  const [pendingFile, setPendingFile] = useState<ImportPreview | null>(null);
  const [fileApproval, setFileApproval] = useState<DataApproval | null>(null);
  const handleImportBotpackFile = async (file: File | ImportPreview) => {
    setError(null);
    setNotice(null);
    try {
      const parsed =
        "manifest" in file ? file : await api.previewImportBotPack({ rawJson: await file.text() });
      if (parsed.manifest.dataModels?.length && !("manifest" in file)) {
        setFileApproval(null);
        setPendingFile(parsed);
        return;
      }
      setInstallingId(parsed.manifest.slug);
      const installed = await api.installBotPack({
        ...("manifest" in file ? fileApproval : null),
        manifest: parsed.manifest,
        source: "file",
        acceptPermissions: true,
        allowIncompatibleOs: !parsed.report.osCompatible,
        locale: locale === "zh" ? "zh" : "en",
      });
      setPendingFile(null);
      bumpBotvisEventVersion();
      await loadTemplates();
      setNotice(
        t(
          `Imported .botpack "${parsed.manifest.name}" (${installed.bots.length} Bot(s)) safely with approval_required guardrails.`,
          `已安全导入离线包「${parsed.manifest.name}」（${installed.bots.length} 个 Bot，默认权限 approval_required，定时任务已暂停）。`,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingId(null);
    }
  };

  const handleSmokeTestPack = async (pack: BotPackLockRecord) => {
    setPackBusyId(pack.packInstanceId);
    setError(null);
    try {
      const result = await api.runBotPackSmokeTest(pack.packInstanceId);
      setActiveSmokeModal({ packName: pack.name, result });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPackBusyId(null);
    }
  };

  const handleOpenUpdateMerge = async (
    pack: BotPackLockRecord,
    options?: { readonly directApplyIfClean?: boolean | undefined },
  ) => {
    if (
      requiresBotvisAccountLoginForStoreInstall({
        source: pack.source,
        storeSlug: pack.source === "cloud" ? pack.slug : null,
        accountConnected: accountState?.connected === true,
      })
    ) {
      setError(
        t(
          "Please sign in to your Botvis account before updating apps from the store.",
          "请先登录 Botvis 账号后再下载更新应用商店中的应用。",
        ),
      );
      openBotvisWelcomeOnboarding();
      return;
    }
    setPackBusyId(pack.packInstanceId);
    setError(null);
    setNotice(null);
    try {
      const plan = await api.planBotPackUpdate(pack.packInstanceId, { cloudSlug: pack.slug });
      if (options?.directApplyIfClean && canDirectApplyBotPackUpdate(plan, pack.dataModels)) {
        const isProtectedPack =
          plan.protectionMode === "store_protected" || pack.protectionMode === "store_protected";
        const applied = await api.applyBotPackUpdate(pack.packInstanceId, {
          ...(isProtectedPack
            ? { cloudSlug: pack.slug, targetManifest: plan.targetManifest }
            : { targetManifest: plan.targetManifest }),
          resolutions: [],
          confirmStructuralChanges: true,
        });
        bumpBotvisEventVersion();
        await loadTemplates();
        setNotice(
          t(
            `Updated "${pack.name}" to v${applied.pack.version} (rollback snapshot saved).`,
            `已将「${pack.name}」更新至 v${applied.pack.version}（已自动备份回滚快照）。`,
          ),
        );
        return;
      }
      setActiveUpdateModal({ pack, plan });
    } catch (err) {
      if (isBotStoreAuthRequiredError(err)) {
        setError(
          t(
            "Please sign in to your Botvis account before updating apps from the store.",
            "请先登录 Botvis 账号后再下载更新应用商店中的应用。",
          ),
        );
        openBotvisWelcomeOnboarding();
        void loadTemplates();
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setPackBusyId(null);
    }
  };

  const handleDirectUpdateTemplate = async (
    tpl: BotTemplate,
    installState: ReturnType<
      typeof resolveStoreItemInstallState<BotPackLockRecord, LocalBotStoreLink>
    >,
  ) => {
    const target = installState.updateTarget;
    if (!target) return;
    if (target.kind === "pack") {
      await handleOpenUpdateMerge(target.pack, { directApplyIfClean: true });
      return;
    }
    if (
      requiresBotvisAccountLoginForStoreInstall({
        source: tpl.source,
        storeSlug: tpl.storeSlug,
        accountConnected: accountState?.connected === true,
      })
    ) {
      setError(
        t(
          "Please sign in to your Botvis account before updating apps from the store.",
          "请先登录 Botvis 账号后再下载更新应用商店中的应用。",
        ),
      );
      openBotvisWelcomeOnboarding();
      return;
    }
    setInstallingId(tpl.id);
    setError(null);
    setNotice(null);
    try {
      const pulled = await api.pullCloudBotStoreListing(target.slug, {
        updateExistingBotId: target.botId,
      });
      bumpBotvisEventVersion();
      await loadTemplates();
      setNotice(
        t(
          `Updated "${tpl.name}" to v${pulled.installedVersion}.`,
          `已将「${tpl.name}」更新至 v${pulled.installedVersion}。`,
        ),
      );
    } catch (err) {
      if (isBotStoreAuthRequiredError(err)) {
        setError(
          t(
            "Please sign in to your Botvis account before updating apps from the store.",
            "请先登录 Botvis 账号后再下载更新应用商店中的应用。",
          ),
        );
        openBotvisWelcomeOnboarding();
        void loadTemplates();
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setInstallingId(null);
    }
  };

  const handleRollbackPack = async (pack: BotPackLockRecord) => {
    setPackBusyId(pack.packInstanceId);
    setError(null);
    try {
      const res = await api.rollbackBotPackUpdate(pack.packInstanceId);
      bumpBotvisEventVersion();
      await loadTemplates();
      setNotice(
        t(
          `Rolled back "${pack.name}" to v${res.pack.version}.`,
          `已将「${pack.name}」1 秒回滚至 v${res.pack.version}。`,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPackBusyId(null);
    }
  };

  const handleOpenUninstallPlan = async (pack: BotPackLockRecord) => {
    setPackBusyId(pack.packInstanceId);
    setError(null);
    try {
      const plan = await api.planBotPackUninstall(pack.packInstanceId);
      setActiveUninstallPlan(plan);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPackBusyId(null);
    }
  };

  const publishCapability = useMemo(
    () => resolveStorePublishCapability(accountState),
    [accountState],
  );

  const { exportable: exportableBots, protectedBots } = useMemo(
    () => partitionExportableBots(bots),
    [bots],
  );

  const myPublishedListings = useMemo(
    () => cloudListings.filter((item) => item.isOwner),
    [cloudListings],
  );

  const activeUiLocale: "en" | "zh" = locale === "zh" ? "zh" : "en";

  const allTemplates = useMemo(
    () =>
      cloudListings
        .filter((item) => item.status === "published" || item.isOwner)
        .map((item) => cloudListingToBotTemplate(item, activeUiLocale)),
    [activeUiLocale, cloudListings],
  );

  const installedLinkBySlug = useMemo(() => {
    const map = new Map<string, LocalBotStoreLink>();
    for (const link of localStoreLinks) {
      if (link.role === "installed") {
        map.set(link.slug, link);
      }
    }
    return map;
  }, [localStoreLinks]);

  const publishedLinkBySlug = useMemo(() => {
    const map = new Map<string, LocalBotStoreLink>();
    for (const link of localStoreLinks) {
      if (link.role === "published") {
        map.set(link.slug, link);
      }
    }
    return map;
  }, [localStoreLinks]);

  const existingBotByName = useMemo(() => {
    const map = new Map<string, string>();
    for (const bot of bots) {
      map.set(bot.name.trim().toLowerCase(), bot.id);
    }
    return map;
  }, [bots]);

  const localeMatchedCount = useMemo(
    () =>
      allTemplates.filter((tpl) => matchesStoreLocale(tpl.availableLocales, activeUiLocale)).length,
    [activeUiLocale, allTemplates],
  );

  const installViewStateByTemplateId = useMemo(() => {
    const map = new Map<
      string,
      ReturnType<typeof resolveStoreItemInstallState<BotPackLockRecord, LocalBotStoreLink>> & {
        readonly installedBotId: string | null;
      }
    >();
    for (const tpl of allTemplates) {
      const isCloud = tpl.source === "cloud";
      const isCluster = tpl.kind === "cluster";
      const installedCloudLink =
        isCloud && tpl.storeSlug ? (installedLinkBySlug.get(tpl.storeSlug) ?? null) : null;
      const installState = resolveStoreItemInstallState({
        item: {
          source: isCloud ? "cloud" : "builtin",
          storeSlug: tpl.storeSlug ?? "",
          storeListingId: tpl.storeListingId ?? "",
          version: tpl.version ?? "",
        },
        installedPacks,
        installedCloudLink,
      });
      const installedBotId =
        Object.values(installState.matchingPack?.memberMap ?? {})[0]?.botId ??
        installState.installedCloudLink?.botId ??
        (!isCluster ? (existingBotByName.get(tpl.name.trim().toLowerCase()) ?? null) : null);
      map.set(tpl.id, {
        ...installState,
        installedBotId,
      });
    }
    return map;
  }, [allTemplates, existingBotByName, installedLinkBySlug, installedPacks]);

  const pendingUpdates = useMemo(
    () => getPendingStoreUpdates(allTemplates, installViewStateByTemplateId),
    [allTemplates, installViewStateByTemplateId],
  );
  const updatableCount = pendingUpdates.length;

  const filtered = useMemo(
    () =>
      filterStoreCatalogItems(allTemplates, {
        category,
        publisherFilter,
        localeScope,
        activeLocale: activeUiLocale,
        query,
        updatesOnly,
        hasUpdate: (tpl) => Boolean(installViewStateByTemplateId.get(tpl.id)?.hasUpdate),
      }),
    [
      activeUiLocale,
      allTemplates,
      category,
      installViewStateByTemplateId,
      localeScope,
      publisherFilter,
      query,
      updatesOnly,
    ],
  );

  const selectedTemplate = useMemo(
    () => allTemplates.find((tpl) => tpl.id === selectedTemplateId) ?? null,
    [allTemplates, selectedTemplateId],
  );

  const openPublishDialog = (initialBotIds?: ReadonlyArray<string>) => {
    const defaultBot = exportableBots.find((b) => b.id !== "bot-default") ?? exportableBots[0];
    setSelectedModel("");
    setPublishPromptMode("publish");
    setSelectedPromptBotIds(
      initialBotIds && initialBotIds.length > 0
        ? [...initialBotIds]
        : defaultBot
          ? [defaultBot.id]
          : [],
    );
    setSelectedUpdateSlug(myPublishedListings[0]?.slug ?? "");
    setPromptCopied(false);
    setPublishDialogOpen(true);
  };

  const openUpdateDialog = (listing: CloudBotStoreListing) => {
    const linked = publishedLinkBySlug.get(listing.slug);
    const linkedExportable = linked ? exportableBots.find((b) => b.id === linked.botId) : undefined;
    setSelectedModel("");
    setPublishPromptMode("update");
    setSelectedUpdateSlug(listing.slug);
    setSelectedPromptBotIds(linkedExportable ? [linkedExportable.id] : []);
    setPromptCopied(false);
    setPublishDialogOpen(true);
  };

  const activeUpdateListing = useMemo(
    () => myPublishedListings.find((item) => item.slug === selectedUpdateSlug) ?? null,
    [myPublishedListings, selectedUpdateSlug],
  );

  const selectedPromptBots = useMemo(
    () =>
      selectedPromptBotIds
        .map((id) => exportableBots.find((b) => b.id === id))
        .filter((b): b is (typeof exportableBots)[number] => Boolean(b))
        .map((b) => ({ id: b.id, name: b.name })),
    [exportableBots, selectedPromptBotIds],
  );

  const publishTargetLocales = useMemo<ReadonlyArray<string>>(
    () =>
      publishLocalePreset === "zh" ? ["zh"] : publishLocalePreset === "en" ? ["en"] : ["zh", "en"],
    [publishLocalePreset],
  );

  const generatedStorePrompt = useMemo(
    () =>
      buildBotStoreAssistantPrompt({
        mode: publishPromptMode,
        recommendedModelHint,
        locale: activeUiLocale,
        selectedBots: selectedPromptBots,
        targetLocales: publishTargetLocales,
        targetListing: activeUpdateListing
          ? {
              slug: activeUpdateListing.slug,
              name: activeUpdateListing.name,
              latestVersion: activeUpdateListing.latestVersion,
              pendingVersion: activeUpdateListing.pendingVersion,
            }
          : null,
        publisherMode: publishCapability.mode,
      }),
    [
      activeUiLocale,
      activeUpdateListing,
      publishCapability.mode,
      publishPromptMode,
      recommendedModelHint,
      publishTargetLocales,
      selectedPromptBots,
    ],
  );

  const togglePromptBot = (botId: string) => {
    setSelectedPromptBotIds((prev) =>
      prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId],
    );
    setPromptCopied(false);
  };

  const handleCopyStorePrompt = async () => {
    try {
      await navigator.clipboard.writeText(generatedStorePrompt);
      setPromptCopied(true);
      setNotice(
        t(
          "Copied Bot Store prompt. Paste it into any Botvis chat to let Botvis prepare assets and submit for you.",
          "已复制上架提示词！粘贴发送给 Botvis 即可自动准备素材并完成提审上架。",
        ),
      );
    } catch {
      setError(
        t(
          "Clipboard access unavailable. Please select and copy the prompt manually.",
          "无法访问剪贴板，请直接选中上方提示词手动复制。",
        ),
      );
    }
  };

  const handleLaunchStorePromptInChat = () => {
    const targetBotId = bots.find((b) => b.id === "bot-default")?.id ?? bots[0]?.id ?? null;
    if (!targetBotId) {
      void handleCopyStorePrompt();
      return;
    }
    quoteBotvisAssetInComposer({
      botId: targetBotId,
      conversationId: null,
      assetId: `store-prompt-${publishPromptMode}`,
      draftText: generatedStorePrompt,
    });
    setPublishDialogOpen(false);
    setBotvisSettingsOpen(false);
    setBotvisWorkspaceMode("bot");
    void navigate({ to: "/$", params: { _splat: "botvis" } });
  };

  const handleOpenBot = (botId: string) => {
    selectBotvisBot(botId);
    setBotvisSettingsOpen(false);
    setBotvisWorkspaceMode("bot");
    void navigate({ to: "/$", params: { _splat: "botvis" } });
  };

  const handleDeployTemplate = async (tpl: BotTemplate, options?: BotStoreDeployOptions) => {
    if (
      requiresBotvisAccountLoginForStoreInstall({
        source: tpl.source,
        storeSlug: tpl.storeSlug,
        accountConnected: accountState?.connected === true,
      })
    ) {
      setError(
        t(
          "Please sign in to your Botvis account before downloading and installing store apps.",
          "下载安装应用商店中的应用需先登录 Botvis 账号，请登录后重试。",
        ),
      );
      openBotvisWelcomeOnboarding();
      return;
    }
    setInstallingId(tpl.id);
    setError(null);
    setFailedInstallListingId(null);
    setNotice(null);
    const installLocale: "zh" | "en" = locale === "zh" ? "zh" : "en";
    const deployOptions: BotStoreDeployOptions = {
      acceptPermissions: options?.acceptPermissions ?? true,
      allowIncompatibleOs: options?.allowIncompatibleOs ?? false,
      enableAppTelemetry: options?.enableAppTelemetry ?? false,
      ...(options?.attemptId ? { attemptId: options.attemptId } : {}),
      slotBindings: options?.slotBindings,
      dataBindings: options?.dataBindings,
      acceptedDataModels: options?.acceptedDataModels,
    };
    try {
      if (typeof api.installBotPack === "function") {
        const payload = buildBotPackInstallPayload(tpl, {
          ...deployOptions,
          locale: installLocale,
        });
        const installed = await api.installBotPack(payload);
        bumpBotvisEventVersion();
        await loadTemplates();
        selectBotvisBot(installed.primaryBotId);
        setBotvisDraftConversation(installed.primaryBotId, true);
        setBotvisSettingsOpen(false);
        setBotvisWorkspaceMode("bot");
        void navigate({ to: "/$", params: { _splat: "botvis" } });
        return;
      }

      if (tpl.source === "cloud" && tpl.storeSlug) {
        const installedLink = installedLinkBySlug.get(tpl.storeSlug);
        const pulled = await api.pullCloudBotStoreListing(
          tpl.storeSlug,
          installedLink?.botId ? { updateExistingBotId: installedLink.botId } : undefined,
        );
        bumpBotvisEventVersion();
        await loadTemplates();
        selectBotvisBot(pulled.bot.id);
        setBotvisDraftConversation(pulled.bot.id, true);
        setBotvisSettingsOpen(false);
        setBotvisWorkspaceMode("bot");
        void navigate({ to: "/$", params: { _splat: "botvis" } });
        return;
      }

      if (typeof api.installBotTemplate === "function") {
        const installed = await api.installBotTemplate(tpl.id, {
          locale: installLocale,
          reuseExisting: tpl.kind === "cluster",
        });
        bumpBotvisEventVersion();
        selectBotvisBot(installed.primaryBotId);
        setBotvisDraftConversation(installed.primaryBotId, true);
        setBotvisSettingsOpen(false);
        setBotvisWorkspaceMode("bot");
        void navigate({ to: "/$", params: { _splat: "botvis" } });
        return;
      }

      const created = await api.createBot({
        name: tpl.name,
        customRoleLabel: tpl.customRoleLabel,
        avatar: tpl.avatar,
        description: tpl.description,
        instructions: tpl.instructions,
        chatIntro: tpl.chatIntro ?? null,
        starterPrompts: tpl.starterPrompts,
        projectScope: tpl.projectScope,
        defaultProvider: tpl.defaultProvider,
        defaultModel: tpl.defaultModel,
        permissionMode: tpl.permissionMode,
        memoryPolicy: tpl.memoryPolicy,
        toolWhitelist: tpl.toolWhitelist,
        tags: tpl.suggestedTags ?? [],
        enabled: true,
      });
      bumpBotvisEventVersion();
      selectBotvisBot(created.id);
      setBotvisDraftConversation(created.id, true);
      setBotvisSettingsOpen(false);
      setBotvisWorkspaceMode("bot");
      void navigate({ to: "/$", params: { _splat: "botvis" } });
    } catch (err) {
      if (isBotStoreAuthRequiredError(err)) {
        setError(
          t(
            "Please sign in to your Botvis account before downloading and installing store apps.",
            "下载安装应用商店中的应用需先登录 Botvis 账号，请登录后重试。",
          ),
        );
        openBotvisWelcomeOnboarding();
        void loadTemplates();
      } else {
        setError(err instanceof Error ? err.message : String(err));
        if (tpl.source === "cloud" && tpl.storeListingId) {
          setFailedInstallListingId(tpl.storeListingId);
        }
      }
    } finally {
      setInstallingId(null);
    }
  };

  const resolveTemplateInstallViewState = (tpl: BotTemplate) => {
    const cached = installViewStateByTemplateId.get(tpl.id);
    if (cached) return cached;
    const isCloud = tpl.source === "cloud";
    const isCluster = tpl.kind === "cluster";
    const installedCloudLink =
      isCloud && tpl.storeSlug ? (installedLinkBySlug.get(tpl.storeSlug) ?? null) : null;
    const installState = resolveStoreItemInstallState({
      item: {
        source: isCloud ? "cloud" : "builtin",
        storeSlug: tpl.storeSlug ?? "",
        storeListingId: tpl.storeListingId ?? "",
        version: tpl.version ?? "",
      },
      installedPacks,
      installedCloudLink,
    });
    const installedBotId =
      Object.values(installState.matchingPack?.memberMap ?? {})[0]?.botId ??
      installState.installedCloudLink?.botId ??
      (!isCluster ? (existingBotByName.get(tpl.name.trim().toLowerCase()) ?? null) : null);
    return {
      ...installState,
      installedBotId,
    };
  };

  const clusterCount = allTemplates.filter((tpl) => tpl.kind === "cluster").length;

  const updateMergeModalNode = activeUpdateModal ? (
    <BotPackUpdateMergeModal
      pack={activeUpdateModal.pack}
      plan={activeUpdateModal.plan}
      onClose={() => setActiveUpdateModal(null)}
      onApplied={async () => {
        bumpBotvisEventVersion();
        await loadTemplates();
        setNotice(
          t(
            `Updated "${activeUpdateModal.pack.name}" with 3-way semantic merge & rollback snapshot.`,
            `已完成「${activeUpdateModal.pack.name}」的三路语义合并升级，并自动生成一键回滚快照。`,
          ),
        );
      }}
      onRolledBack={async () => {
        bumpBotvisEventVersion();
        await loadTemplates();
        setNotice(
          t(
            `Rolled back "${activeUpdateModal.pack.name}" successfully.`,
            `已一键回滚「${activeUpdateModal.pack.name}」。`,
          ),
        );
      }}
      onDetached={async () => {
        bumpBotvisEventVersion();
        await loadTemplates();
        setNotice(
          t(
            `Detached "${activeUpdateModal.pack.name}" from upstream.`,
            `已将「${activeUpdateModal.pack.name}」脱离上游转为纯本地维护。`,
          ),
        );
      }}
    />
  ) : null;

  if (pendingFile?.manifest.dataModels?.length) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        <h2>{pendingFile.manifest.name}</h2>
        <DataModelPicker models={pendingFile.manifest.dataModels} onChange={setFileApproval} />
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button variant="outline" disabled={!!installingId} onClick={() => setPendingFile(null)}>
            {t("Cancel", "取消")}
          </Button>
          <Button
            disabled={!fileApproval || !!installingId}
            onClick={() => void handleImportBotpackFile(pendingFile)}
          >
            {t("Install", "安装")}
          </Button>
        </div>
      </div>
    );
  }
  if (selectedTemplate) {
    const selectedState = resolveTemplateInstallViewState(selectedTemplate);
    const isSelectedUpdating =
      installingId === selectedTemplate.id ||
      (selectedState.matchingPack !== null &&
        packBusyId === selectedState.matchingPack.packInstanceId);
    return (
      <>
        <BotStoreDetailPageView
          key={selectedTemplate.id}
          template={selectedTemplate}
          cloudListing={
            selectedTemplate.storeSlug
              ? (cloudListings.find((item) => item.slug === selectedTemplate.storeSlug) ?? null)
              : null
          }
          existingBotByName={existingBotByName}
          installedBotId={selectedState.installedBotId}
          installedVersion={selectedState.installedVersion}
          hasUpdate={selectedState.hasUpdate}
          updating={isSelectedUpdating}
          updateNotice={notice}
          updateError={error}
          accountState={accountState}
          accountLoaded={accountLoaded}
          capabilityConfigs={capabilityConfigs}
          installingId={installingId}
          autoInstallRequested={
            Boolean(selectedTemplate.storeSlug) &&
            pendingAutoInstallSlug === selectedTemplate.storeSlug
          }
          onAutoInstallHandled={() => setPendingAutoInstallSlug(null)}
          onBack={() => {
            setPendingAutoInstallSlug(null);
            onBack();
          }}
          onDeploy={handleDeployTemplate}
          onUpdate={
            selectedState.hasUpdate && selectedState.updateTarget
              ? () => handleDirectUpdateTemplate(selectedTemplate, selectedState)
              : undefined
          }
          onOpenBot={handleOpenBot}
          onOpenGatewaySettings={() => {
            void navigate({ to: "/connectors" as never });
          }}
        />
        {updateMergeModalNode}
      </>
    );
  }

  return (
    <div className="@container mx-auto flex w-full max-w-[1320px] flex-col gap-6">
      {/* App Store Header */}
      <section className="flex flex-col gap-4 border-b border-border/70 pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <StoreIcon className="size-5 shrink-0 text-primary" />
            <h2 className="text-xl font-semibold tracking-tight text-foreground">
              {t("AI App Store", "AI 应用商店")}
            </h2>
            <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
              {t(`${allTemplates.length} Apps`, `${allTemplates.length} 款应用`)}
            </span>
            {clusterCount > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-2 py-0.5 text-xs font-medium tabular-nums text-primary">
                <BoxesIcon className="size-3" />
                {t(`${clusterCount} Suites`, `${clusterCount} 套套件`)}
              </span>
            ) : null}
          </div>
          <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
            {t(
              "Install ready-to-run AI Apps with built-in workspaces, local data tables, and scheduled automation.",
              "一键获取带专属工作台、本地数据表与定时任务的 AI 应用。",
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={importFileRef}
            type="file"
            accept=".botpack,.json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleImportBotpackFile(file);
              e.target.value = "";
            }}
          />
          <Button
            size="xs"
            variant="outline"
            data-bot-store-import-btn=""
            onClick={() => importFileRef.current?.click()}
          >
            <FolderUpIcon className="size-3.5" />
            <span>{t("Import Package", "导入离线包")}</span>
          </Button>
          <Button
            size="xs"
            variant="outline"
            data-bot-store-export-btn=""
            onClick={() => setExportWizardOpen(true)}
          >
            <DownloadIcon className="size-3.5" />
            <span>{t("Package & Export", "脱敏打包")}</span>
          </Button>
          {canAccessDeveloperCenter(accountState, localStoreLinks, cloudListings) ? (
            <Button
              size="xs"
              variant="outline"
              data-bot-store-developer-center-btn=""
              onClick={() => {
                void navigate({ to: "/$", params: { _splat: "developer-center" } });
              }}
            >
              <BarChart3Icon className="size-3.5" />
              <span>{t("Developer Center", "开发者中心")}</span>
            </Button>
          ) : null}
          {publishCapability.mode === "developer_role_required" ? (
            <Button
              size="xs"
              variant="outline"
              data-bot-store-publish-locked=""
              onClick={() => openPublishDialog()}
            >
              <LockIcon className="size-3.5 text-amber-500" />
              <span>{t("Certified Developers Only", "申请认证开发者上架")}</span>
            </Button>
          ) : (
            <Button
              size="xs"
              data-bot-store-publish-btn=""
              onClick={() => {
                if (!accountState?.connected) {
                  void navigate({ to: "/settings/botvis-account" as never });
                  return;
                }
                openPublishDialog();
              }}
            >
              <CloudUploadIcon className="size-3.5" />
              <span>
                {!accountState?.connected
                  ? t("Sign in to Publish", "登录后上架应用")
                  : publishCapability.mode === "official_direct"
                    ? t("Publish Official App", "上架官方应用")
                    : t("Submit AI App", "提交上架审核")}
              </span>
            </Button>
          )}
          <Button
            size="xs"
            variant="outline"
            disabled={loading}
            onClick={() => void loadTemplates()}
          >
            <RefreshCwIcon className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>{t("Refresh", "刷新")}</span>
          </Button>
        </div>
      </section>

      {updatableCount > 0 ? (
        <section className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs">
          <span className="inline-flex items-center gap-1 font-semibold tabular-nums text-amber-800 dark:text-amber-300">
            <ArrowUpCircleIcon className="size-4" />
            {t("Updates", "待更新")} ({updatableCount})
          </span>
          {pendingUpdates.map(({ item, installedVersion }) => (
            <button
              key={item.id}
              type="button"
              onClick={() => openTemplate(item.id)}
              className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-amber-500/30 bg-background px-3 py-2 text-left hover:border-amber-500"
            >
              <span className="min-w-0 font-semibold wrap-anywhere">{item.name}</span>
              <span className="tabular-nums text-muted-foreground wrap-anywhere">
                {installedVersion ? `v${installedVersion} → ` : null}v{item.version}
              </span>
              <ArrowRightIcon className="size-3.5 text-muted-foreground" />
            </button>
          ))}
        </section>
      ) : null}

      {/* C3 · Role Status & My Publications Review Tracking */}
      {accountState?.connected && publishCapability.mode === "developer_role_required" ? (
        <section
          data-store-user-role-banner=""
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/8 px-4 py-3 text-xs"
        >
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2 font-semibold text-foreground">
              <LockIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
              <span>
                {t(
                  "Standard User · Local .botpack Export Enabled, Store Publishing Locked",
                  "当前身份：普通用户（可自由导出/导入本地 .botpack 分享；上架官方商城需认证开发者）",
                )}
              </span>
              {publishCapability.developerApplication?.status === "pending" ? (
                <Badge variant="warning" size="sm">
                  {t("Application Pending", "开发者认证审核中")}
                </Badge>
              ) : publishCapability.developerApplication?.status === "rejected" ? (
                <Badge variant="error" size="sm">
                  {t("Application Rejected", "认证申请已驳回")}
                </Badge>
              ) : null}
            </div>
            {publishCapability.developerApplication?.status === "rejected" &&
            publishCapability.developerApplication.reviewNote ? (
              <p className="text-[11px] text-destructive-foreground">
                {t("Rejection note: ", "驳回理由：")}
                {publishCapability.developerApplication.reviewNote}
              </p>
            ) : null}
          </div>
          <a
            href={publishCapability.applyUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-500/40 bg-background px-2.5 text-xs font-medium text-foreground hover:bg-accent"
          >
            <span>{t("Apply at /account", "前往官网 /account 申请认证开发者")}</span>
            <ExternalLinkIcon className="size-3" />
          </a>
        </section>
      ) : null}

      {accountState?.connected && myPublishedListings.length > 0 ? (
        <section
          data-my-publications-section=""
          className="space-y-2.5 rounded-xl border border-border bg-card p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
              <CloudUploadIcon className="size-4 text-primary" />
              <span>
                {t(
                  `My Publications (${myPublishedListings.length})`,
                  `我的发布与审核状态（${myPublishedListings.length}）`,
                )}
              </span>
              <Badge variant={publishCapability.role === "admin" ? "default" : "info"} size="sm">
                {publishCapability.role === "admin"
                  ? t("👑 Admin · Direct Official Publish", "👑 管理员 · 免审直发官方出品")
                  : t(
                      "🟦 Certified Developer · Reviewed Publish",
                      "🟦 认证开发者 · 提交后进入审核",
                    )}
              </Badge>
            </div>
          </div>
          <div className="grid gap-2.5 md:grid-cols-2">
            {myPublishedListings.map((listing) => {
              const review = resolveListingReviewDisplay(listing);
              const isOfficial = listing.publisherType === "official";
              return (
                <div
                  key={listing.id}
                  data-my-publication-card={listing.slug}
                  className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-border/80 bg-background/60 px-3 py-2.5 text-xs"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-foreground">{listing.name}</span>
                      <Badge variant="outline" size="sm">
                        v{listing.latestVersion}
                      </Badge>
                      <Badge variant={isOfficial ? "default" : "info"} size="sm">
                        {isOfficial
                          ? t("👑 Official", "👑 官方出品")
                          : t("🟦 Developer", "🟦 认证开发者")}
                      </Badge>
                      {review.status === "pending_review" ? (
                        <Badge variant="warning" size="sm">
                          {t("Pending Review", "待审核")}
                        </Badge>
                      ) : review.status === "rejected" ? (
                        <Badge variant="error" size="sm">
                          {t("Rejected", "已驳回")}
                        </Badge>
                      ) : review.status === "published" ? (
                        <Badge variant="success" size="sm">
                          {t("Published", "已上架")}
                        </Badge>
                      ) : (
                        <Badge variant="secondary" size="sm">
                          {listing.status}
                        </Badge>
                      )}
                      {review.hasPendingUpdate && review.pendingVersion ? (
                        <Badge variant="warning" size="sm">
                          {t(
                            `v${review.pendingVersion} under review`,
                            `新版 v${review.pendingVersion} 待审核（旧版不受影响）`,
                          )}
                        </Badge>
                      ) : null}
                    </div>
                    {review.status === "rejected" && review.reviewNote ? (
                      <div className="text-[11px] text-destructive-foreground">
                        {t("Rejection reason: ", "驳回理由：")}
                        {review.reviewNote}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        void navigate({
                          to: "/$",
                          params: { _splat: "developer-center" },
                          state: { developerListingId: listing.id },
                        });
                      }}
                    >
                      <Code2Icon className="size-3" />
                      <span>{t("Dev & Test", "源码与验证")}</span>
                    </Button>
                    <Button size="xs" variant="outline" onClick={() => openUpdateDialog(listing)}>
                      <ArrowUpCircleIcon className="size-3" />
                      <span>{t("Submit Update", "发新版")}</span>
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* B1/B2/B3 · Installed AI Apps Compact Collapsible Bar */}
      {installedPacks.length > 0 ? (
        <section
          data-installed-bot-packs=""
          className="space-y-2.5 rounded-2xl border border-border bg-card px-4 py-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
              <BoxesIcon className="size-4 text-primary" />
              <span>
                {t(
                  `Installed AI Apps (${installedPacks.length})`,
                  `已安装的 AI 应用（${installedPacks.length}）`,
                )}
              </span>
              <span className="hidden text-[11px] font-normal text-muted-foreground sm:inline">
                {t(
                  "Supports smart updates, rollback, smoke test & clean uninstall",
                  "支持语义升级、1 秒回滚、试跑与一键卸载",
                )}
              </span>
            </div>
            <Button size="xs" variant="ghost" onClick={() => setInstalledExpanded((prev) => !prev)}>
              <span>
                {installedExpanded ? t("Collapse", "收起管理") : t("Manage Installed", "展开管理")}
              </span>
            </Button>
          </div>
          {installedExpanded ? (
            <>
              <div className="grid gap-2.5 pt-1 md:grid-cols-2">
                {installedPacks.map((pack) => {
                  const memberCount = Object.keys(pack.memberMap).length;
                  const isBusy = packBusyId === pack.packInstanceId;
                  return (
                    <div
                      key={pack.packInstanceId}
                      data-installed-pack-card={pack.packInstanceId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-background/60 px-3 py-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-foreground">{pack.name}</span>
                          <Badge variant="outline" size="sm">
                            v{pack.version}
                          </Badge>
                          <Badge variant="secondary" size="sm">
                            {t(`${memberCount} Bot(s)`, `${memberCount} 个成员`)}
                          </Badge>
                          {pack.protectionMode === "store_protected" ? (
                            <Badge variant="warning" size="sm">
                              <LockIcon className="mr-1 size-2.5" />
                              {pack.publisherType === "official"
                                ? t("👑 Protected", "👑 加密受保护")
                                : t("🟦 Protected", "🟦 加密受保护")}
                            </Badge>
                          ) : null}
                          {pack.detached ? (
                            <Badge variant="warning" size="sm">
                              <UnlinkIcon className="mr-1 size-2.5" />
                              {t("Detached", "已脱离上游")}
                            </Badge>
                          ) : null}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">
                          {pack.dataDir}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={isBusy}
                          onClick={() => void handleSmokeTestPack(pack)}
                        >
                          <PlayIcon className="size-3" />
                          <span>{t("Smoke Test", "冒烟试跑")}</span>
                        </Button>
                        {!pack.detached && pack.source === "cloud" ? (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={isBusy}
                            onClick={() => void handleOpenUpdateMerge(pack)}
                          >
                            <ArrowUpCircleIcon className="size-3" />
                            <span>{t("Smart Update", "语义升级")}</span>
                          </Button>
                        ) : null}
                        {pack.rollbackSnapshots.length > 0 ? (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={isBusy}
                            onClick={() => void handleRollbackPack(pack)}
                          >
                            <RotateCcwIcon className="size-3" />
                            <span>{t("Rollback", "回滚")}</span>
                          </Button>
                        ) : null}
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={isBusy}
                          onClick={() => void handleOpenUninstallPlan(pack)}
                        >
                          <Trash2Icon className="size-3 text-destructive" />
                          <span>{t("Uninstall", "卸载")}</span>
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="pt-2">
                <AppTelemetryPrivacyCard />
              </div>
            </>
          ) : null}
        </section>
      ) : null}

      {/* Filter & Search Bar */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="flex flex-wrap items-center gap-1 rounded-xl border border-border/75 bg-muted/35 p-1 text-xs">
            {(
              [
                { value: "all", en: "Explore All", zh: "探索全部" },
                { value: "media", en: "Video & Social", zh: "音视频与社媒" },
                { value: "clusters", en: "Multi-Role Suites", zh: "多角色套件" },
                { value: "ecommerce", en: "E-Commerce", zh: "电商实战" },
                { value: "engineering", en: "Dev & Ops", zh: "研发与运维" },
                { value: "general", en: "Productivity", zh: "效率工具" },
              ] as const
            ).map((item) => (
              <button
                key={item.value}
                type="button"
                onClick={() => setCategory(item.value)}
                className={`cursor-pointer rounded-lg px-2.5 py-1.5 transition-colors ${
                  category === item.value
                    ? "bg-background font-medium text-foreground shadow-xs"
                    : "text-muted-foreground hover:bg-background/60 hover:text-foreground"
                }`}
              >
                {t(item.en, item.zh)}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-bot-store-updates-filter-btn=""
              aria-pressed={updatesOnly}
              onClick={() => setUpdatesOnly((prev) => !prev)}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs transition-colors ${
                updatesOnly
                  ? "border-primary bg-primary/10 font-medium text-primary shadow-xs"
                  : updatableCount > 0
                    ? "border-amber-500/40 bg-amber-500/10 font-medium text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
                    : "border-border/75 bg-muted/35 text-muted-foreground hover:bg-background/60 hover:text-foreground"
              }`}
            >
              <ArrowUpCircleIcon className="size-3.5" />
              <span>{t("Updates", "待更新")}</span>
              {updatableCount > 0 ? (
                <span
                  className={`inline-flex min-w-4 items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] leading-none font-semibold tabular-nums ${
                    updatesOnly
                      ? "bg-primary/15 text-primary"
                      : "bg-amber-500/20 text-amber-700 dark:text-amber-200"
                  }`}
                >
                  {updatableCount}
                </span>
              ) : null}
            </button>
            <div
              data-bot-store-publisher-filter=""
              className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-border/75 bg-muted/35 p-1 text-xs"
            >
              {(
                [
                  { value: "all", en: "All Sources", zh: "全部来源" },
                  { value: "official", en: "Official", zh: "官方出品" },
                  { value: "developer", en: "Certified Dev", zh: "认证开发者" },
                ] as const
              ).map((item) => (
                <button
                  key={item.value}
                  type="button"
                  data-publisher-filter-btn={item.value}
                  onClick={() => setPublisherFilter(item.value)}
                  className={`cursor-pointer rounded-lg px-2.5 py-1.5 transition-colors ${
                    publisherFilter === item.value
                      ? "bg-background font-medium text-foreground shadow-xs"
                      : "text-muted-foreground hover:bg-background/60 hover:text-foreground"
                  }`}
                >
                  {t(item.en, item.zh)}
                </button>
              ))}
            </div>
            <div
              data-bot-store-locale-filter=""
              className="inline-flex items-center gap-1 rounded-xl border border-border/75 bg-muted/35 p-1 text-xs"
            >
              {(
                [
                  {
                    value: "current",
                    en: activeUiLocale === "zh" ? "Chinese Only" : "Current Language",
                    zh: "当前语言",
                  },
                  { value: "all", en: "All Languages", zh: "全部语言" },
                ] as const
              ).map((item) => (
                <button
                  key={item.value}
                  type="button"
                  data-locale-filter-btn={item.value}
                  onClick={() => setLocaleScope(item.value)}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 transition-colors ${
                    localeScope === item.value
                      ? "bg-background font-medium text-foreground shadow-xs"
                      : "text-muted-foreground hover:bg-background/60 hover:text-foreground"
                  }`}
                >
                  {item.value === "current" ? <GlobeIcon className="size-3.5" /> : null}
                  <span>{t(item.en, item.zh)}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="relative w-full lg:max-w-xs">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-3 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            size="sm"
            className="pl-8"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("Search AI Apps, workflows, tools...", "搜索 AI 应用、场景或能力...")}
          />
        </div>
      </div>

      {notice ? (
        <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      ) : null}

      {cloudStoreError ? (
        <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-800 dark:text-amber-300">
          {t(
            `Cloud AI App Store unavailable (${cloudStoreError}).`,
            `云端 AI 应用商店暂不可达（${cloudStoreError}）。`,
          )}
        </div>
      ) : null}

      {error ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive-foreground">
          <span>{error}</span>
          {failedInstallListingId ? (
            <Button
              size="xs"
              variant="outline"
              data-bot-store-report-install-error=""
              onClick={() => openBotvisAppDiagnosticModal({ listingId: failedInstallListingId })}
            >
              {t("Report to Developer", "上报给开发者")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {/* App Store Grid (Compact 2-column cards with sleek low-height visual banner + crisp HTML highlights) */}
      {loading && allTemplates.length === 0 ? (
        <div className="py-16 text-center text-xs text-muted-foreground">
          {t("Loading AI Apps...", "正在加载 AI 应用商店...")}
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 py-16 text-center text-xs text-muted-foreground">
          <span>
            {updatesOnly
              ? updatableCount === 0
                ? t("All installed AI Apps are up to date.", "已安装的 AI 应用均已是最新版本。")
                : t(
                    "No pending updates match your current search or filters.",
                    "当前筛选条件下暂无待更新的 AI 应用。",
                  )
              : localeScope === "current" && allTemplates.length > 0 && localeMatchedCount === 0
                ? t(
                    "No AI Apps match your current app language yet.",
                    "当前软件语言下暂无匹配的 AI 应用。",
                  )
                : t("No matching AI Apps found.", "暂无匹配的 AI 应用。")}
          </span>
          {updatesOnly && updatableCount > 0 ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                setCategory("all");
                setPublisherFilter("all");
                setQuery("");
              }}
            >
              <ArrowUpCircleIcon className="size-3.5" />
              <span>
                {t(
                  `Show All Pending Updates (${updatableCount})`,
                  `查看全部待更新应用（${updatableCount}）`,
                )}
              </span>
            </Button>
          ) : updatesOnly ? (
            <Button size="xs" variant="outline" onClick={() => setUpdatesOnly(false)}>
              <span>{t("Show All Apps", "查看全部应用")}</span>
            </Button>
          ) : localeScope === "current" && allTemplates.length > localeMatchedCount ? (
            <Button size="xs" variant="outline" onClick={() => setLocaleScope("all")}>
              <GlobeIcon className="size-3.5" />
              <span>
                {t(
                  `Show All Languages (${allTemplates.length})`,
                  `查看全部语言应用（${allTemplates.length}）`,
                )}
              </span>
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="grid gap-5 @3xl:grid-cols-2">
          {filtered.map((tpl) => {
            const title = tpl.name;
            const roleLabel = tpl.customRoleLabel;
            const description = tpl.description;
            const isCluster = tpl.kind === "cluster";
            const isCloud = tpl.source === "cloud";
            const publisherType = resolveTemplatePublisherType(tpl);
            const isProtectedStoreTpl = resolveTemplateProtectionMode(tpl) === "store_protected";
            const cloudListing = isCloud
              ? cloudListings.find((item) => item.slug === tpl.storeSlug)
              : undefined;
            const installState = resolveTemplateInstallViewState(tpl);
            const matchingActivePack = installState.matchingPack;
            const hasCloudUpdate = installState.hasUpdate;
            const clusterMembers = tpl.clusterMembers ?? [];
            const installedBotId = installState.installedBotId;
            const depCount = tpl.dependencies?.length ?? 0;
            const isPackUpdating =
              (matchingActivePack !== null && packBusyId === matchingActivePack.packInstanceId) ||
              (hasCloudUpdate && installingId === tpl.id);
            const posterUrl =
              tpl.demoVideo?.posterUrl && !failedPosterIds.has(tpl.id)
                ? tpl.demoVideo.posterUrl
                : null;
            const hasVideo = Boolean(tpl.demoVideo?.url);
            const demoChapters = tpl.demoVideo?.chapters ?? [];
            const cardHighlights = (
              tpl.highlights && tpl.highlights.length > 0
                ? tpl.highlights.map((item) =>
                    item.replace(/^[a-z0-9]+(?:-[a-z0-9]+)+[:：]\s*/i, ""),
                  )
                : demoChapters.map((ch) =>
                    ch.description ? `${ch.title} · ${ch.description}` : ch.title,
                  )
            ).slice(0, 3);
            const visibleCaps = (tpl.linkedCapabilities ?? []).slice(0, 4);
            const extraCapCount = Math.max(
              0,
              (tpl.linkedCapabilities ?? []).length - visibleCaps.length,
            );

            const renderVisualPreview = () => {
              if (posterUrl) {
                return (
                  <button
                    type="button"
                    onClick={() => openTemplate(tpl.id)}
                    className="relative block h-[184px] w-full cursor-pointer overflow-hidden border-b border-border/60 bg-[#0d1021] text-left"
                  >
                    <img
                      src={posterUrl}
                      alt={title}
                      loading="lazy"
                      onError={() => markPosterFailed(tpl.id)}
                      className="size-full object-cover object-center transition-transform duration-300 group-hover:scale-[1.02]"
                    />
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-black/25" />
                    <div className="absolute top-3 left-3 flex items-center gap-1.5">
                      <span
                        data-card-publisher-badge={publisherType}
                        className="inline-flex items-center rounded-md bg-black/70 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm"
                      >
                        {publisherType === "official"
                          ? t("Official", "官方出品")
                          : t("Certified Dev", "认证开发者")}
                      </span>
                    </div>
                    <span className="absolute right-3 bottom-3 inline-flex items-center gap-1.5 rounded-md bg-black/75 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-sm">
                      {hasVideo ? (
                        <>
                          <PlayCircleIcon className="size-3.5" />
                          <span>{t("Watch Demo", "实机演示")}</span>
                        </>
                      ) : (
                        <>
                          <EyeIcon className="size-3.5" />
                          <span>{t("Preview", "操作视图")}</span>
                        </>
                      )}
                    </span>
                  </button>
                );
              }
              if (demoChapters.length > 0) {
                return (
                  <button
                    type="button"
                    onClick={() => openTemplate(tpl.id)}
                    className="flex w-full cursor-pointer flex-col justify-between gap-2 border-b border-border/60 bg-muted/35 p-4 text-left"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-primary">
                        {t("Workflow Preview", "核心操作流程预览")}
                      </span>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {demoChapters.length} {t("steps", "步闭环")}
                      </span>
                    </div>
                    <div className="grid gap-1.5 sm:grid-cols-2">
                      {demoChapters.slice(0, 4).map((ch) => (
                        <div
                          key={`${ch.timeLabel}-${ch.title}`}
                          className="flex min-w-0 items-center gap-1.5 rounded-lg border border-border/60 bg-card/85 px-2.5 py-1.5 text-[11px]"
                        >
                          <span className="shrink-0 font-mono text-[10px] tabular-nums text-primary">
                            {ch.timeLabel}
                          </span>
                          <span className="min-w-0 truncate font-medium text-foreground">
                            {ch.title}
                          </span>
                        </div>
                      ))}
                    </div>
                  </button>
                );
              }
              return null;
            };

            const visualPreview = renderVisualPreview();

            return (
              <div
                key={tpl.id}
                data-bot-store-card={tpl.id}
                className={`group flex flex-col justify-between overflow-hidden rounded-xl border bg-card transition-colors hover:border-primary/40 ${
                  hasCloudUpdate
                    ? "border-amber-500/70"
                    : isCluster
                      ? "border-primary/30"
                      : "border-border/80"
                }`}
              >
                {hasCloudUpdate ? (
                  <div className="flex items-center gap-2 bg-amber-500/15 px-4 py-2 text-xs font-semibold text-amber-800 dark:text-amber-300">
                    <ArrowUpCircleIcon className="size-4 shrink-0" />
                    <span className="truncate">{title}</span>
                    <span className="ml-auto shrink-0 tabular-nums">
                      {t(`v${tpl.version} Ready`, `可更新 v${tpl.version}`)}
                    </span>
                  </div>
                ) : null}
                {visualPreview}

                <div className="flex flex-1 flex-col justify-between">
                  <div className="space-y-3 p-4">
                    {/* App Store Header Row */}
                    <div className="flex items-start justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => openTemplate(tpl.id)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                      >
                        {isCluster && clusterMembers.length > 0 ? (
                          <div className="flex shrink-0 -space-x-2">
                            {clusterMembers.slice(0, 3).map((member) => (
                              <div key={member.templateId} className="rounded-lg ring-2 ring-card">
                                <BotvisBotAvatar
                                  avatar={member.avatar}
                                  botId={member.templateId}
                                  state="idle"
                                  size={34}
                                  decorative
                                />
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="shrink-0 overflow-hidden rounded-xl border border-border/60">
                            <BotvisBotAvatar
                              avatar={tpl.avatar}
                              botId={tpl.id}
                              state="idle"
                              size={44}
                              decorative
                            />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[15px] font-semibold tracking-tight text-foreground group-hover:text-primary">
                            {title}
                          </div>
                          <div className="mt-0.5 truncate text-xs text-muted-foreground">
                            {isCluster
                              ? t(
                                  `Multi-Role Suite · ${clusterMembers.length} Roles`,
                                  `多角色套件 · ${clusterMembers.length} 角色`,
                                )
                              : roleLabel}
                          </div>
                        </div>
                      </button>

                      {/* Primary CTA: Get / Open / Update */}
                      <Button
                        size="xs"
                        variant={
                          installedBotId && !hasCloudUpdate && !isPackUpdating
                            ? "secondary"
                            : "default"
                        }
                        className="mt-0.5 shrink-0"
                        disabled={installingId !== null || isPackUpdating}
                        onClick={() => {
                          if (hasCloudUpdate && installState.updateTarget) {
                            void handleDirectUpdateTemplate(tpl, installState);
                            return;
                          }
                          if (installedBotId) {
                            selectBotvisBot(installedBotId);
                            setBotvisWorkspaceMode("bot");
                            setBotvisDraftConversation(installedBotId, false);
                            void navigate({ to: "/" as never });
                            return;
                          }
                          openTemplate(tpl.id);
                        }}
                      >
                        {isPackUpdating
                          ? t("Updating...", "更新中...")
                          : installingId === tpl.id
                            ? t("Installing...", "获取中...")
                            : hasCloudUpdate
                              ? t("Update", "更新")
                              : installedBotId
                                ? t("Open", "打开")
                                : t("Get", "获取")}
                      </Button>
                    </div>

                    {/* Clear Value Description */}
                    <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                      {description}
                    </p>

                    {/* Compact 3-Item Key Capability Highlights */}
                    {cardHighlights.length > 0 ? (
                      <ul className="space-y-1.5 border-t border-border/55 pt-3">
                        {cardHighlights.map((item) => (
                          <li
                            key={item}
                            className="flex items-start gap-2 text-xs leading-snug text-foreground/90"
                          >
                            <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                            <span className="line-clamp-1">{item}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}

                    {/* Cluster pipeline preview */}
                    {isCluster && clusterMembers.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1 rounded-lg bg-muted/35 px-3 py-2 text-[11px]">
                        {clusterMembers.map((member, idx) => (
                          <span key={member.templateId} className="inline-flex items-center gap-1">
                            <span className="rounded-md bg-primary/10 px-1.5 py-0.5 font-medium text-foreground">
                              {member.roleLabel}
                            </span>
                            {idx < clusterMembers.length - 1 ? (
                              <ArrowRightIcon className="size-3 text-muted-foreground" />
                            ) : null}
                          </span>
                        ))}
                      </div>
                    ) : null}

                    {/* Clean Compact Capability & Trust Tags */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {!posterUrl ? (
                        <Badge
                          data-card-publisher-badge={publisherType}
                          variant={publisherType === "official" ? "default" : "info"}
                          size="sm"
                        >
                          {publisherType === "official"
                            ? t("Official", "官方出品")
                            : t("Certified Dev", "认证开发者")}
                        </Badge>
                      ) : null}
                      {installedBotId && !hasCloudUpdate ? (
                        <Badge variant="success" size="sm">
                          <CheckCircle2Icon className="mr-1 size-3" />
                          {t("Installed", "已安装")}
                        </Badge>
                      ) : null}
                      {visibleCaps.map((cap) => {
                        const meta = CAPABILITY_META[cap];
                        return (
                          <span
                            key={cap}
                            className="rounded-md bg-muted/55 px-2 py-0.5 text-[11px] text-muted-foreground"
                          >
                            {meta ? t(meta.en, meta.zh) : cap}
                          </span>
                        );
                      })}
                      {extraCapCount > 0 ? (
                        <span className="rounded-md bg-muted/55 px-2 py-0.5 text-[11px] tabular-nums text-muted-foreground">
                          +{extraCapCount}
                        </span>
                      ) : null}
                      {depCount > 0 ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-muted/55 px-2 py-0.5 text-[11px] tabular-nums text-muted-foreground">
                          <WrenchIcon className="size-3" />
                          {t(`${depCount} Deps`, `${depCount} 项环境`)}
                        </span>
                      ) : null}
                      <span
                        data-card-locales-badge=""
                        className="inline-flex items-center gap-1 rounded-md bg-muted/55 px-2 py-0.5 text-[11px] text-muted-foreground"
                      >
                        <GlobeIcon className="size-3" />
                        {formatStoreLocalesLabel(tpl.availableLocales, activeUiLocale)}
                      </span>
                    </div>
                  </div>

                  {/* App Store Card Footer */}
                  <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-4 py-2.5 text-xs text-muted-foreground">
                    <div className="flex min-w-0 items-center gap-2 truncate">
                      {isCloud ? (
                        <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums">
                          <CloudIcon className="size-3" />v{tpl.version ?? "1.0.0"}
                          {typeof tpl.installCount === "number"
                            ? ` · ${tpl.installCount} ${t("installs", "次获取")}`
                            : ""}
                        </span>
                      ) : (
                        <span>{t("Built-in", "内置应用")}</span>
                      )}
                      {isProtectedStoreTpl ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400">
                          <LockIcon className="size-3" />
                          {t("Protected", "加密保护")}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {cloudListing && cloudListing.isOwner ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          data-bot-store-update-btn={cloudListing.slug}
                          onClick={() => openUpdateDialog(cloudListing)}
                        >
                          <ArrowUpCircleIcon className="size-3" />
                          <span>{t("Release", "发新版")}</span>
                        </Button>
                      ) : null}
                      <Button size="xs" variant="ghost" onClick={() => openTemplate(tpl.id)}>
                        <EyeIcon className="size-3" />
                        <span>{t("Details", "查看详情")}</span>
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {publishDialogOpen ? (
        <PublishDialog>
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col gap-4 overflow-y-auto workspace-card p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <SparklesIcon className="size-4 text-primary" />
                  <h3 className="text-sm font-semibold text-foreground">
                    {publishPromptMode === "update"
                      ? t("Update AI App Version via Botvis Chat", "通过 Botvis 对话自动化更新版本")
                      : t("Publish My AI App via Botvis Chat", "通过 Botvis 对话一键上架 AI 应用")}
                  </h3>
                </div>
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  {t(
                    "No manual forms needed. Copy the prompt below (or send it directly to Botvis) and Botvis will inspect your Bot, draft bilingual copy & optional visuals, run privacy sanitization, and submit for you.",
                    "无需手工填写繁琐表单。复制下方提示词发给 Botvis（或直接一键发送），Botvis 会用内置能力自动完成脱敏预检、双语文案、封面/截图素材准备与提交审核。",
                  )}
                </p>
              </div>
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={() => {
                  setPublishDialogOpen(false);
                }}
              >
                <XIcon className="size-4" />
              </Button>
            </div>

            <div className="space-y-3.5 text-xs">
              {publishCapability.mode === "developer_role_required" ? (
                <div
                  data-publish-dialog-role-locked=""
                  className="space-y-2.5 rounded-xl border border-amber-500/35 bg-amber-500/8 p-3.5"
                >
                  <div className="flex items-center gap-2 font-semibold text-foreground">
                    <LockIcon className="size-4 text-amber-600 dark:text-amber-400" />
                    <span>
                      {t(
                        "Store Publishing Requires Certified Developer Role",
                        "仅认证开发者可上架到 Botvis 官方商城",
                      )}
                    </span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {t(
                      "As a standard user, you can still freely export and share your own local Bots as offline .botpack files. To list on Botvis Store, submit a developer certification application on /account.",
                      "普通用户可继续使用「脱敏打包 / 导出」功能导出本地自建 Bot 的 .botpack 文件离线分享给他人；如需上架到官方商城，请先前往官网 /account 申请认证开发者。",
                    )}
                  </p>
                  {publishCapability.developerApplication?.status === "pending" ? (
                    <Badge variant="warning" size="sm">
                      {t(
                        "Current Application: Pending Admin Review",
                        "当前状态：开发者认证申请审核中",
                      )}
                    </Badge>
                  ) : publishCapability.developerApplication?.status === "rejected" ? (
                    <div className="text-[11px] text-destructive-foreground">
                      {t("Previous application rejected: ", "上次申请已驳回：")}
                      {publishCapability.developerApplication.reviewNote || "-"}
                    </div>
                  ) : null}
                  <div className="pt-1">
                    <a
                      href={publishCapability.applyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90"
                    >
                      <span>
                        {t("Go to /account to Apply", "前往官网 /account 申请认证开发者")}
                      </span>
                      <ExternalLinkIcon className="size-3.5" />
                    </a>
                  </div>
                </div>
              ) : (
                <>
                  {publishCapability.mode === "review_required" ? (
                    <div className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-[11px] text-muted-foreground">
                      {t(
                        "🟦 Certified Developer: Botvis submits to admin review before publication. Existing live versions stay unaffected during update review.",
                        "🟦 认证开发者通道：Botvis 提交后进入管理员审核（发新版审核期间线上旧版不受影响），可在「我的发布」追踪进度。",
                      )}
                    </div>
                  ) : publishCapability.mode === "official_direct" ? (
                    <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3 py-2 text-[11px] text-emerald-700 dark:text-emerald-300">
                      {t(
                        "👑 Official Admin: Botvis publishes directly without review as Botvis Official.",
                        "👑 管理员免审通道：Botvis 提交后直接以「👑 官方出品」身份生效上架。",
                      )}
                    </div>
                  ) : null}

                  {/* Workflow Mode Switcher: First-Time Publish vs Automated Version Update */}
                  <div
                    data-bot-store-prompt-mode-tabs=""
                    className="grid grid-cols-2 gap-1.5 rounded-xl border border-border/80 bg-muted/25 p-1"
                  >
                    <button
                      type="button"
                      data-prompt-mode-btn="publish"
                      onClick={() => {
                        setPublishPromptMode("publish");
                        setPromptCopied(false);
                      }}
                      className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                        publishPromptMode === "publish"
                          ? "bg-primary text-primary-foreground shadow-xs"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground"
                      }`}
                    >
                      <CloudUploadIcon className="size-3.5" />
                      <span>{t("Publish New Bot / Cluster", "首次上架 Bot / 集群")}</span>
                    </button>
                    <button
                      type="button"
                      data-prompt-mode-btn="update"
                      onClick={() => {
                        setPublishPromptMode("update");
                        const targetSlug = selectedUpdateSlug || myPublishedListings[0]?.slug || "";
                        if (targetSlug) {
                          setSelectedUpdateSlug(targetSlug);
                          const linked = publishedLinkBySlug.get(targetSlug);
                          const linkedExportable = linked
                            ? exportableBots.find((b) => b.id === linked.botId)
                            : undefined;
                          setSelectedPromptBotIds(linkedExportable ? [linkedExportable.id] : []);
                        } else {
                          setSelectedPromptBotIds([]);
                        }
                        setPromptCopied(false);
                      }}
                      className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                        publishPromptMode === "update"
                          ? "bg-primary text-primary-foreground shadow-xs"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground"
                      }`}
                    >
                      <ArrowUpCircleIcon className="size-3.5" />
                      <span>
                        {t(
                          `Auto Version Update${myPublishedListings.length > 0 ? ` (${myPublishedListings.length})` : ""}`,
                          `自动化版本更新${myPublishedListings.length > 0 ? ` (${myPublishedListings.length})` : ""}`,
                        )}
                      </span>
                    </button>
                  </div>

                  <label className="block font-medium text-foreground">
                    {t("Default Botvis model", "Botvis 默认模型")}
                    <select
                      required
                      value={recommendedModelHint}
                      onChange={(event) => {
                        setSelectedModel(event.target.value);
                        setPromptCopied(false);
                      }}
                      className="mt-1 block w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                    >
                      <option value="" disabled>
                        {publishingModels.size
                          ? t("Choose a model", "请选择模型")
                          : t(
                              "Connect the Botvis provider to load models",
                              "请先连接 Botvis 提供方以加载模型",
                            )}
                      </option>
                      {Array.from(publishingModels, ([slug, name]) => (
                        <option key={slug} value={slug}>
                          {name === slug ? name : `${name} (${slug})`}
                        </option>
                      ))}
                    </select>
                  </label>

                  {/* Optional Quick Target Picker */}
                  {publishPromptMode === "update" ? (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block font-medium text-foreground">
                          {t("Target Published Listing", "选择要发新版的云端商城包")}
                        </label>
                        <select
                          data-update-listing-select=""
                          value={selectedUpdateSlug}
                          onChange={(e) => {
                            const slug = e.target.value;
                            setSelectedUpdateSlug(slug);
                            const linked = publishedLinkBySlug.get(slug);
                            setSelectedPromptBotIds(linked ? [linked.botId] : []);
                            setPromptCopied(false);
                          }}
                          className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                        >
                          <option value="">
                            {t("Let Botvis list & pick in chat", "不指定（让 Botvis 列出后选择）")}
                          </option>
                          {myPublishedListings.map((item) => (
                            <option key={item.slug} value={item.slug}>
                              {item.name} ({item.slug} · v{item.latestVersion})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block font-medium text-foreground">
                          {t("Linked Local Bot (Optional)", "关联本地自建 Bot（可选）")}
                        </label>
                        <select
                          value={selectedPromptBotIds[0] ?? ""}
                          onChange={(e) => {
                            const id = e.target.value;
                            setSelectedPromptBotIds(id ? [id] : []);
                            setPromptCopied(false);
                          }}
                          className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                        >
                          <option value="">
                            {t("Auto-match by Botvis", "让 Botvis 自动匹配")}
                          </option>
                          {exportableBots.map((bot) => (
                            <option key={bot.id} value={bot.id}>
                              {bot.name} ({bot.id})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ) : (
                    <div>
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <label className="font-medium text-foreground">
                          {t(
                            "Select Local Bot(s) (Optional · Multi-select for Cluster)",
                            "预选本地自建 Bot（可选，多选将自动按协同集群上架）",
                          )}
                        </label>
                        {selectedPromptBotIds.length > 0 ? (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedPromptBotIds([]);
                              setPromptCopied(false);
                            }}
                            className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground"
                          >
                            {t("Clear (let Botvis ask)", "清空（让 Botvis 帮我选）")}
                          </button>
                        ) : null}
                      </div>
                      {exportableBots.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {exportableBots.map((bot) => {
                            const selected = selectedPromptBotIds.includes(bot.id);
                            return (
                              <button
                                key={bot.id}
                                type="button"
                                data-prompt-bot-chip={bot.id}
                                onClick={() => togglePromptBot(bot.id)}
                                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] transition-colors ${
                                  selected
                                    ? "border-primary bg-primary/12 font-medium text-foreground"
                                    : "border-border bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground"
                                }`}
                              >
                                <span
                                  className={`size-2 rounded-full ${selected ? "bg-primary" : "bg-muted-foreground/40"}`}
                                />
                                <span>{bot.name}</span>
                              </button>
                            );
                          })}
                          {protectedBots.map((bot) => (
                            <span
                              key={bot.id}
                              aria-label={t(
                                `${bot.name} (Protected store package cannot be re-published)`,
                                `${bot.name}（受保护商城包禁止二次上架）`,
                              )}
                              className="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-muted/40 px-2.5 py-1.5 text-[11px] text-muted-foreground/70"
                            >
                              <LockIcon className="size-3" />
                              <span>{bot.name}</span>
                            </span>
                          ))}
                        </div>
                      ) : (
                        <div className="rounded-lg border border-dashed border-border bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
                          {t(
                            "No exportable local Bots found yet. You can still copy the prompt to ask Botvis to guide you.",
                            "暂未发现可上架的本地自建 Bot（受保护商城包不可二次上架），你仍可先复制提示词让 Botvis 引导创建并上架。",
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Target Publishing Languages Picker */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="font-medium text-foreground">
                        {t("Target Store Languages", "目标发布语言与市场")}
                      </label>
                      <span className="text-[11px] text-muted-foreground">
                        {t(
                          "Store automatically shows apps matching the user's app language",
                          "应用商店将按用户当前软件语言自动筛选展示",
                        )}
                      </span>
                    </div>
                    <div data-publish-locale-preset-group="" className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          {
                            value: "zh",
                            en: "Chinese Only",
                            zh: "仅中文（中国市场）",
                          },
                          {
                            value: "zh_en",
                            en: "EN + ZH (Global)",
                            zh: "中英双语（全球）",
                          },
                          {
                            value: "en",
                            en: "English Only",
                            zh: "仅英文（海外市场）",
                          },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          data-publish-locale-preset={opt.value}
                          onClick={() => {
                            setPublishLocalePreset(opt.value);
                            setPromptCopied(false);
                          }}
                          className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                            publishLocalePreset === opt.value
                              ? "border-primary bg-primary/12 text-foreground"
                              : "border-border bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground"
                          }`}
                        >
                          <GlobeIcon className="size-3" />
                          <span>{t(opt.en, opt.zh)}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Built-in Capabilities Strip */}
                  <div className="grid gap-2 rounded-xl border border-border/70 bg-muted/20 p-3 sm:grid-cols-2">
                    <div className="flex items-start gap-2 text-[11px] text-muted-foreground">
                      <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
                      <span>
                        {t(
                          "Auto privacy sanitization & security audit preflight",
                          "内置脱敏引擎 + 云端同款安全审计前置预检",
                        )}
                      </span>
                    </div>
                    <div className="flex items-start gap-2 text-[11px] text-muted-foreground">
                      <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
                      <span>
                        {t(
                          "Built-in App Store naming, single/multi-language copy & HTML highlights spec",
                          "内置 App Store 命名、单/多语言文案与原生高亮卖点规范",
                        )}
                      </span>
                    </div>
                    <div className="flex items-start gap-2 text-[11px] text-muted-foreground">
                      <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
                      <span>
                        {t(
                          "1600×640 low-density HD close-up banner spec via R2 or ImgTo.link (video optional)",
                          "内置 1600×640 低密度局部高清头图规范（自动托管 R2 / ImgTo.link，视频非必须）",
                        )}
                      </span>
                    </div>
                    <div className="flex items-start gap-2 text-[11px] text-muted-foreground">
                      <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
                      <span>
                        {t(
                          "Auto version diff, SemVer bump & bilingual changelog",
                          "发新版自动对比线上差异、推荐版本号并生成更新日志",
                        )}
                      </span>
                    </div>
                  </div>

                  {/* Ready-to-copy Prompt Preview */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="font-medium text-foreground">
                        {t(
                          "Ready-to-Use Prompt for Botvis",
                          "专属提示词（复制发给 Botvis 即可全程自动办理）",
                        )}
                      </label>
                      <Badge variant="outline" size="sm">
                        {publishPromptMode === "update"
                          ? t("Auto Update Prompt", "自动发新版提示词")
                          : t("Auto Publish Prompt", "自动上架提示词")}
                      </Badge>
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      {t(
                        "Tip: You can also type /publish-bot or /update-bot directly in any Bot or project chat box.",
                        "小提示：也可以在任意 Bot 对话框或项目聊天框中直接输入 /publish-bot 或 /update-bot（支持 /上架、/更新）立即触发。",
                      )}
                    </p>
                    <pre
                      data-bot-store-prompt-preview=""
                      className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-xl border border-border bg-background/90 p-3.5 font-mono text-[11px] leading-relaxed text-foreground select-all"
                    >
                      {generatedStorePrompt}
                    </pre>
                  </div>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setPublishDialogOpen(false);
                }}
              >
                {t("Close", "关闭")}
              </Button>
              {publishCapability.canPublish ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!recommendedModelHint}
                    data-bot-store-copy-prompt=""
                    onClick={() => void handleCopyStorePrompt()}
                  >
                    {promptCopied ? (
                      <CheckIcon className="size-3.5 text-emerald-500" />
                    ) : (
                      <CopyIcon className="size-3.5" />
                    )}
                    <span>
                      {promptCopied
                        ? t("Prompt Copied!", "已复制提示词")
                        : t("Copy Prompt", "一键复制提示词")}
                    </span>
                  </Button>
                  <Button
                    size="xs"
                    disabled={!recommendedModelHint}
                    data-bot-store-launch-chat=""
                    onClick={handleLaunchStorePromptInChat}
                  >
                    <MessageSquarePlusIcon className="size-3.5" />
                    <span>
                      {publishPromptMode === "update"
                        ? t("Open Botvis to Update", "一键发给 Botvis 开始更新")
                        : t("Open Botvis to Publish", "一键发给 Botvis 开始上架")}
                    </span>
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
        </PublishDialog>
      ) : null}

      {exportWizardOpen ? (
        <BotPackExportPublishModal
          bots={bots}
          canPublishCloud={publishCapability.canPublish}
          accountState={accountState}
          onClose={() => setExportWizardOpen(false)}
          onSwitchToAssistantPublish={(botIds) => {
            setExportWizardOpen(false);
            openPublishDialog(botIds);
          }}
          onPublished={async (msg) => {
            setNotice(msg);
            await loadTemplates();
          }}
        />
      ) : null}

      {updateMergeModalNode}

      {activeSmokeModal ? (
        <BotPackSmokeTestModal
          packName={activeSmokeModal.packName}
          result={activeSmokeModal.result}
          onClose={() => setActiveSmokeModal(null)}
        />
      ) : null}

      {activeUninstallPlan ? (
        <BotPackUninstallModal
          plan={activeUninstallPlan}
          onClose={() => setActiveUninstallPlan(null)}
          onUninstalled={async () => {
            bumpBotvisEventVersion();
            await loadTemplates();
            setNotice(
              t(
                `Cleanly uninstalled "${activeUninstallPlan.packName}".`,
                `已完成「${activeUninstallPlan.packName}」的引用计数干净卸载。`,
              ),
            );
          }}
        />
      ) : null}
    </div>
  );
}

export default function BotvisBotStoreView() {
  const t = useBotvisText();
  const router = useRouter();
  const templateId = useLocation({ select: (location) => location.state.botStoreTemplateId });
  const [deepLinkId, setDeepLinkId] = useState<string | null>(null);
  const closeTemplate = () => {
    if (templateId && router.history.canGoBack()) {
      router.history.back();
      return;
    }
    setDeepLinkId(null);
    void router.navigate({ to: "/$", params: { _splat: "bot-store" }, replace: true });
  };
  return (
    <BotvisShell
      section="bot-store"
      title={t("AI App Store", "AI 应用商店")}
      onBack={templateId || deepLinkId ? closeTemplate : undefined}
    >
      <BotvisBotStoreContent
        selectedTemplateId={templateId ?? deepLinkId}
        onBack={closeTemplate}
        onDeepLink={setDeepLinkId}
      />
    </BotvisShell>
  );
}
