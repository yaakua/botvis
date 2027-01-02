import { StackActions, useNavigation } from "@react-navigation/native";
import {
  BOT_STORE_CAPABILITY_META,
  canDirectApplyBotPackUpdate,
  syncStoreUpdates,
  filterStoreCatalogItems,
  getPendingStoreUpdates,
  formatCardHighlightText,
  formatStoreLocalesLabel,
  isBotStoreAuthRequiredError,
  matchesStoreLocale,
  normalizeCloudListingToStoreItem,
  requiresBotvisAccountLoginForStoreInstall,
  resolveStoreItemInstallState,
  resolveStorePublisherType,
  type StoreCatalogItem,
  type StoreCategoryFilter,
  type StoreLocaleScope,
  type StorePublisherFilter,
} from "@t3tools/client-runtime/bot-store";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, Switch, type TextInputInstance, View } from "react-native";
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { SearchField } from "../../components/ui/SearchField";
import { cn } from "../../lib/cn";
import { openSettings } from "../settings/settings-navigation";
import { AppDiagnosticsSheet } from "./AppDiagnosticsSheet";
import { botvisMobileApi } from "./api";
import type {
  MobileBotPackCapabilitySlotBinding,
  MobileBotPackLockRecord,
  MobileBotPackSmokeTestResult,
  MobileBotPackUninstallPlan,
  MobileBotPackUpdatePlan,
  MobileCloudBotStoreListing,
  MobileLocalBotStoreLink,
} from "./botStore.types";
import { BotStoreDetailSheet } from "./BotStoreDetailSheet";
import { BotvisMobileBotAvatar } from "./BotvisMobileBotAvatar";
import { HostConnectionState } from "./HostConnectionState";
import { useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import {
  bumpBotvisMobileRefresh,
  useBotvisWorkspaceSnapshot,
  useOpenBotConversation,
  usePrimaryBotvisEnvironment,
} from "./state";

export type BotStoreRouteParams = {
  readonly slug?: string | undefined;
};

const CATEGORY_OPTIONS: ReadonlyArray<{
  readonly value: StoreCategoryFilter;
  readonly en: string;
  readonly zh: string;
}> = [
  { value: "all", en: "Explore All", zh: "探索全部" },
  { value: "media", en: "Video & Social", zh: "音视频与社媒" },
  { value: "clusters", en: "Suites", zh: "多角色套件" },
  { value: "ecommerce", en: "E-Commerce", zh: "电商实战" },
  { value: "engineering", en: "Dev & Ops", zh: "研发与运维" },
  { value: "general", en: "Productivity", zh: "效率工具" },
];

const PUBLISHER_OPTIONS: ReadonlyArray<{
  readonly value: StorePublisherFilter;
  readonly en: string;
  readonly zh: string;
}> = [
  { value: "all", en: "All Sources", zh: "全部来源" },
  { value: "official", en: "Official", zh: "官方出品" },
  { value: "developer", en: "Certified Dev", zh: "认证开发者" },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function BotStoreScreen(props: { readonly initialSlug?: string | undefined }) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const uiLocale: "en" | "zh" = locale === "zh" ? "zh" : "en";

  const primaryEnv = usePrimaryBotvisEnvironment();
  const environmentId = primaryEnv.environmentId;
  const snapshot = useBotvisWorkspaceSnapshot(environmentId);
  const { openLatestOrCreateBotConversation, startNewBotConversation } = useOpenBotConversation();

  const [cloudListings, setCloudListings] = useState<ReadonlyArray<MobileCloudBotStoreListing>>([]);
  const [localStoreLinks, setLocalStoreLinks] = useState<ReadonlyArray<MobileLocalBotStoreLink>>(
    [],
  );
  const [installedPacks, setInstalledPacks] = useState<ReadonlyArray<MobileBotPackLockRecord>>([]);
  const [accountConnected, setAccountConnected] = useState(false);
  const [cloudStoreError, setCloudStoreError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<StoreCategoryFilter>("all");
  const [publisherFilter, setPublisherFilter] = useState<StorePublisherFilter>("all");
  const [localeScope, setLocaleScope] = useState<StoreLocaleScope>("current");
  const [updatesOnly, setUpdatesOnly] = useState(false);
  const [installedExpanded, setInstalledExpanded] = useState(false);
  const [failedPosterIds, setFailedPosterIds] = useState<ReadonlySet<string>>(() => new Set());

  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [packBusyId, setPackBusyId] = useState<string | null>(null);
  const [reportListingId, setReportListingId] = useState<string | null>(null);

  // Lifecycle action modals for installed packs
  const [smokeResult, setSmokeResult] = useState<{
    readonly packName: string;
    readonly result: MobileBotPackSmokeTestResult;
  } | null>(null);
  const [updateModal, setUpdateModal] = useState<{
    readonly pack: MobileBotPackLockRecord;
    readonly plan: MobileBotPackUpdatePlan;
  } | null>(null);
  const [confirmStructural, setConfirmStructural] = useState(false);
  const [uninstallPlan, setUninstallPlan] = useState<MobileBotPackUninstallPlan | null>(null);
  const [purgeDataOnUninstall, setPurgeDataOnUninstall] = useState(false);
  const [purgeMemoryOnUninstall, setPurgeMemoryOnUninstall] = useState(false);

  const deepLinkAppliedRef = useRef<string | null>(null);
  const searchInputRef = useRef<TextInputInstance>(null);

  const loadStore = useCallback(
    async (opts?: { readonly silent?: boolean }) => {
      if (!environmentId || !primaryEnv.isConnected) return;
      if (opts?.silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);
      let cloudRes: Awaited<ReturnType<typeof botvisMobileApi.listCloudBotStoreListings>> | null =
        null;
      let packsRes: Awaited<ReturnType<typeof botvisMobileApi.listInstalledBotPacks>> | null = null;
      let accountRes: Awaited<ReturnType<typeof botvisMobileApi.getAccountBalance>> | null = null;
      let loadError: string | null = null;
      try {
        const results = await Promise.all([
          botvisMobileApi.listCloudBotStoreListings(environmentId).catch((err) => {
            loadError = err instanceof Error ? err.message : String(err);
            return null;
          }),
          botvisMobileApi.listInstalledBotPacks(environmentId).catch(() => null),
          botvisMobileApi.getAccountBalance(environmentId).catch(() => null),
        ]);
        cloudRes = results[0];
        packsRes = results[1];
        accountRes = results[2];
      } catch (err) {
        loadError = err instanceof Error ? err.message : String(err);
      }
      if (loadError) {
        setError(loadError);
      }
      setInstalledPacks(packsRes ?? []);
      if (cloudRes && packsRes) syncStoreUpdates(environmentId, cloudRes, packsRes);
      setAccountConnected(Boolean(accountRes?.connected));
      if (cloudRes) {
        setCloudListings(cloudRes.items);
        setLocalStoreLinks(cloudRes.localLinks);
        setCloudStoreError(cloudRes.remoteError);
      }
      setLoading(false);
      setRefreshing(false);
    },
    [environmentId, primaryEnv.isConnected],
  );

  const refreshAccountStatus = useCallback(async (): Promise<boolean> => {
    if (!environmentId || !primaryEnv.isConnected) return false;
    const accountRes = await botvisMobileApi.getAccountBalance(environmentId).catch(() => null);
    const connected = Boolean(accountRes?.connected);
    setAccountConnected(connected);
    return connected;
  }, [environmentId, primaryEnv.isConnected]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads store catalog and installed packs when environment connects
  useEffect(() => {
    if (!environmentId || !primaryEnv.isConnected) return;
    const timer = setTimeout(() => {
      void loadStore();
    }, 0);
    return () => clearTimeout(timer);
  }, [environmentId, loadStore, primaryEnv.isConnected]);

  const allItems = useMemo(
    () =>
      cloudListings
        .filter((item) => item.status === "published" || item.isOwner)
        .map((item) => normalizeCloudListingToStoreItem(item, uiLocale)),
    [cloudListings, uiLocale],
  );

  // Open deep-linked slug once loaded
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies initialSlug route param once listings hydrate
  useEffect(() => {
    const slug = props.initialSlug?.trim();
    if (!slug || deepLinkAppliedRef.current === slug || allItems.length === 0) return;
    const matched = allItems.find((item) => item.storeSlug === slug || item.id === slug);
    if (matched) {
      deepLinkAppliedRef.current = slug;
      const timer = setTimeout(() => setSelectedItemId(matched.id), 0);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [allItems, props.initialSlug]);

  const installedLinkBySlug = useMemo(() => {
    const map = new Map<string, MobileLocalBotStoreLink>();
    for (const link of localStoreLinks) {
      if (link.role === "installed") {
        map.set(link.slug, link);
      }
    }
    return map;
  }, [localStoreLinks]);

  const botById = useMemo(() => {
    const map = new Map<string, (typeof snapshot.bots)[number]>();
    for (const bot of snapshot.bots) {
      map.set(bot.id, bot);
    }
    return map;
  }, [snapshot.bots]);

  const existingBotByName = useMemo(() => {
    const map = new Map<string, string>();
    for (const bot of snapshot.bots) {
      map.set(bot.name.trim().toLowerCase(), bot.id);
    }
    return map;
  }, [snapshot.bots]);

  const localeMatchedCount = useMemo(
    () => allItems.filter((item) => matchesStoreLocale(item.availableLocales, uiLocale)).length,
    [allItems, uiLocale],
  );

  const installStateByItemId = useMemo(() => {
    const map = new Map<
      string,
      ReturnType<
        typeof resolveStoreItemInstallState<MobileBotPackLockRecord, MobileLocalBotStoreLink>
      > & { readonly installedBotId: string | null }
    >();
    for (const item of allItems) {
      const installedCloudLink = item.storeSlug
        ? (installedLinkBySlug.get(item.storeSlug) ?? null)
        : null;
      const installState = resolveStoreItemInstallState({
        item,
        installedPacks,
        installedCloudLink,
      });
      const installedBotId =
        item.kind !== "cluster"
          ? (Object.values(installState.matchingPack?.memberMap ?? {})[0]?.botId ??
            installState.installedCloudLink?.botId ??
            existingBotByName.get(item.name.trim().toLowerCase()) ??
            null)
          : (Object.values(installState.matchingPack?.memberMap ?? {})[0]?.botId ??
            installState.installedCloudLink?.botId ??
            null);
      map.set(item.id, { ...installState, installedBotId });
    }
    return map;
  }, [allItems, existingBotByName, installedLinkBySlug, installedPacks]);

  const pendingUpdates = useMemo(
    () => getPendingStoreUpdates(allItems, installStateByItemId),
    [allItems, installStateByItemId],
  );
  const updatableCount = pendingUpdates.length;

  const filtered = useMemo(
    () =>
      filterStoreCatalogItems(allItems, {
        category,
        publisherFilter,
        localeScope,
        activeLocale: uiLocale,
        query,
        updatesOnly,
        hasUpdate: (item) => Boolean(installStateByItemId.get(item.id)?.hasUpdate),
      }),
    [
      allItems,
      category,
      installStateByItemId,
      localeScope,
      publisherFilter,
      query,
      uiLocale,
      updatesOnly,
    ],
  );

  const selectedItem = useMemo(
    () => allItems.find((item) => item.id === selectedItemId) ?? null,
    [allItems, selectedItemId],
  );
  const selectedCloudListing = useMemo(
    () =>
      selectedItem ? (cloudListings.find((l) => l.slug === selectedItem.storeSlug) ?? null) : null,
    [cloudListings, selectedItem],
  );

  const clusterCount = useMemo(
    () => allItems.filter((item) => item.kind === "cluster").length,
    [allItems],
  );

  const markPosterFailed = useCallback((id: string) => {
    setFailedPosterIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const openInstalledBotChat = useCallback(
    async (botId: string, createFresh = false) => {
      if (!environmentId) return;
      let targetBot = botById.get(botId);
      if (!targetBot) {
        const refreshedBots = await botvisMobileApi.listBots(environmentId).catch(() => []);
        targetBot = refreshedBots.find((b) => b.id === botId);
      }
      if (!targetBot) {
        setNotice(t("Installed! Open it from the Bots tab.", "安装完成，可在 Bot 列表打开使用。"));
        return;
      }
      const opened = createFresh
        ? await startNewBotConversation(targetBot)
        : await openLatestOrCreateBotConversation(targetBot);
      if (opened) {
        navigation.dispatch(
          StackActions.push("Thread", {
            environmentId,
            threadId: opened.threadId,
          }),
        );
      }
    },
    [
      botById,
      environmentId,
      navigation,
      openLatestOrCreateBotConversation,
      startNewBotConversation,
      t,
    ],
  );

  const handleInstallItem = async (
    item: StoreCatalogItem,
    options: {
      readonly acceptPermissions: boolean;
      readonly allowIncompatibleOs: boolean;
      readonly enableAppTelemetry: boolean;
      readonly attemptId: string;
      readonly slotBindings: Readonly<Record<string, MobileBotPackCapabilitySlotBinding>>;
    },
  ) => {
    if (!environmentId) return;
    if (
      requiresBotvisAccountLoginForStoreInstall({
        source: item.source,
        storeSlug: item.storeSlug,
        accountConnected,
      })
    ) {
      throw new Error(
        t(
          "Please sign in to your Botvis account on your connected host before installing apps from the store.",
          "下载安装应用商店中的应用需先在已连接主机上登录 Botvis 账号。",
        ),
      );
    }
    setInstallingId(item.id);
    setError(null);
    setNotice(null);
    const slotBindings =
      Object.keys(options.slotBindings).length > 0 ? options.slotBindings : undefined;
    try {
      const res = await botvisMobileApi.installBotPack(environmentId, {
        cloudSlug: item.storeSlug,
        source: "cloud",
        listingId: item.storeListingId,
        acceptPermissions: options.acceptPermissions,
        allowIncompatibleOs: options.allowIncompatibleOs,
        enableAppTelemetry: options.enableAppTelemetry,
        attemptId: options.attemptId,
        slotBindings,
        locale: uiLocale,
        autoBindDataModels: true,
      });
      bumpBotvisMobileRefresh();
      setSelectedItemId(null);
      await loadStore({ silent: true });
      setNotice(t(`Installed "${item.name}" successfully.`, `已成功安装「${item.name}」。`));
      await openInstalledBotChat(res.primaryBotId, true);
      setInstallingId(null);
    } catch (err) {
      if (isBotStoreAuthRequiredError(err)) {
        setAccountConnected(false);
      }
      setInstallingId(null);
      throw err;
    }
  };

  const handleSmokeTest = async (pack: MobileBotPackLockRecord) => {
    if (!environmentId) return;
    setPackBusyId(pack.packInstanceId);
    setError(null);
    try {
      const result = await botvisMobileApi.runBotPackSmokeTest(environmentId, pack.packInstanceId);
      setSmokeResult({ packName: pack.name, result });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setPackBusyId(null);
  };

  const handleOpenUpdatePlan = async (
    pack: MobileBotPackLockRecord,
    options?: { readonly directApplyIfClean?: boolean | undefined },
  ) => {
    if (!environmentId) return;
    if (
      requiresBotvisAccountLoginForStoreInstall({
        source: pack.source,
        storeSlug: pack.source === "cloud" ? pack.slug : null,
        accountConnected,
      })
    ) {
      setError(
        t(
          "Please sign in to your Botvis account on your connected host before updating apps from the store.",
          "请先在已连接主机上登录 Botvis 账号后再下载更新应用商店中的应用。",
        ),
      );
      return;
    }
    const directApplyIfClean = Boolean(options?.directApplyIfClean);
    setPackBusyId(pack.packInstanceId);
    setError(null);
    setNotice(null);
    let plan: MobileBotPackUpdatePlan | null = null;
    try {
      plan = await botvisMobileApi.planBotPackUpdate(environmentId, pack.packInstanceId, {
        cloudSlug: pack.slug,
      });
    } catch (err) {
      if (isBotStoreAuthRequiredError(err)) {
        setAccountConnected(false);
        setError(
          t(
            "Please sign in to your Botvis account on your connected host before updating apps from the store.",
            "请先在已连接主机上登录 Botvis 账号后再下载更新应用商店中的应用。",
          ),
        );
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
      setPackBusyId(null);
      return;
    }

    if (directApplyIfClean && canDirectApplyBotPackUpdate(plan)) {
      try {
        const res = await botvisMobileApi.applyBotPackUpdate(environmentId, pack.packInstanceId, {
          cloudSlug: pack.slug,
          confirmStructuralChanges: true,
          resolutions: [],
        });
        bumpBotvisMobileRefresh();
        await loadStore({ silent: true });
        setNotice(
          t(
            `Updated "${pack.name}" to v${res.pack.version}.`,
            `已将「${pack.name}」更新至 v${res.pack.version}。`,
          ),
        );
      } catch (err) {
        if (isBotStoreAuthRequiredError(err)) {
          setAccountConnected(false);
          setError(
            t(
              "Please sign in to your Botvis account on your connected host before updating apps from the store.",
              "请先在已连接主机上登录 Botvis 账号后再下载更新应用商店中的应用。",
            ),
          );
        } else {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
      setPackBusyId(null);
      return;
    }

    setConfirmStructural(!plan.structuralChanges.requiresExplicitConfirm);
    setUpdateModal({ pack, plan });
    setPackBusyId(null);
  };

  const handleDirectUpdateItem = async (
    item: StoreCatalogItem,
    installState: ReturnType<typeof resolveCardInstallState>,
  ) => {
    if (!environmentId || !installState.updateTarget) return;
    if (installState.updateTarget.kind === "pack") {
      await handleOpenUpdatePlan(installState.updateTarget.pack, { directApplyIfClean: true });
      return;
    }
    if (
      requiresBotvisAccountLoginForStoreInstall({
        source: item.source,
        storeSlug: item.storeSlug,
        accountConnected,
      })
    ) {
      setError(
        t(
          "Please sign in to your Botvis account on your connected host before updating apps from the store.",
          "请先在已连接主机上登录 Botvis 账号后再下载更新应用商店中的应用。",
        ),
      );
      return;
    }
    setInstallingId(item.id);
    setError(null);
    setNotice(null);
    try {
      const pulled = await botvisMobileApi.pullCloudBotStoreListing(
        environmentId,
        installState.updateTarget.slug,
        { updateExistingBotId: installState.updateTarget.botId },
      );
      bumpBotvisMobileRefresh();
      await loadStore({ silent: true });
      setNotice(
        t(
          `Updated "${item.name}" to v${pulled.installedVersion}.`,
          `已将「${item.name}」更新至 v${pulled.installedVersion}。`,
        ),
      );
    } catch (err) {
      if (isBotStoreAuthRequiredError(err)) {
        setAccountConnected(false);
        setError(
          t(
            "Please sign in to your Botvis account on your connected host before updating apps from the store.",
            "请先在已连接主机上登录 Botvis 账号后再下载更新应用商店中的应用。",
          ),
        );
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
    setInstallingId(null);
  };

  const handleApplyUpdate = async () => {
    if (!environmentId || !updateModal) return;
    if (
      requiresBotvisAccountLoginForStoreInstall({
        source: updateModal.pack.source,
        storeSlug: updateModal.pack.source === "cloud" ? updateModal.pack.slug : null,
        accountConnected,
      })
    ) {
      setError(
        t(
          "Please sign in to your Botvis account on your connected host before updating apps from the store.",
          "请先在已连接主机上登录 Botvis 账号后再下载更新应用商店中的应用。",
        ),
      );
      return;
    }
    const acceptedDataModels = confirmStructural
      ? updateModal.plan.targetManifest?.dataModels
      : undefined;
    setPackBusyId(updateModal.pack.packInstanceId);
    setError(null);
    try {
      const res = await botvisMobileApi.applyBotPackUpdate(
        environmentId,
        updateModal.pack.packInstanceId,
        {
          cloudSlug: updateModal.pack.slug,
          confirmStructuralChanges: confirmStructural,
          acceptedDataModels,
          resolutions: updateModal.plan.conflicts.map((conflict) => ({
            conflictId: conflict.id,
            resolution: "merge_both",
          })),
        },
      );
      setUpdateModal(null);
      bumpBotvisMobileRefresh();
      await loadStore({ silent: true });
      setNotice(
        t(
          `Updated "${updateModal.pack.name}" to v${res.pack.version}.`,
          `已将「${updateModal.pack.name}」升级至 v${res.pack.version}。`,
        ),
      );
    } catch (err) {
      if (isBotStoreAuthRequiredError(err)) {
        setAccountConnected(false);
        setError(
          t(
            "Please sign in to your Botvis account on your connected host before updating apps from the store.",
            "请先在已连接主机上登录 Botvis 账号后再下载更新应用商店中的应用。",
          ),
        );
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
    setPackBusyId(null);
  };

  const handleRollback = async (pack: MobileBotPackLockRecord) => {
    if (!environmentId) return;
    setPackBusyId(pack.packInstanceId);
    setError(null);
    try {
      const res = await botvisMobileApi.rollbackBotPackUpdate(environmentId, pack.packInstanceId);
      bumpBotvisMobileRefresh();
      await loadStore({ silent: true });
      setNotice(
        t(
          `Restored "${pack.name}" to v${res.pack.version}.`,
          `已将「${pack.name}」恢复至 v${res.pack.version}。`,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setPackBusyId(null);
  };

  const handleOpenUninstall = async (pack: MobileBotPackLockRecord) => {
    if (!environmentId) return;
    setPackBusyId(pack.packInstanceId);
    setError(null);
    try {
      const plan = await botvisMobileApi.planBotPackUninstall(environmentId, pack.packInstanceId);
      setPurgeDataOnUninstall(false);
      setPurgeMemoryOnUninstall(false);
      setUninstallPlan(plan);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setPackBusyId(null);
  };

  const handleConfirmUninstall = async () => {
    if (!environmentId || !uninstallPlan) return;
    setPackBusyId(uninstallPlan.packInstanceId);
    setError(null);
    const dataDisposition = purgeDataOnUninstall ? "purge" : "backup";
    const memoryDisposition = purgeMemoryOnUninstall ? "purge" : "backup";
    try {
      await botvisMobileApi.uninstallBotPack(environmentId, uninstallPlan.packInstanceId, {
        dataDisposition,
        memoryDisposition,
      });
      const removedName = uninstallPlan.packName;
      setUninstallPlan(null);
      bumpBotvisMobileRefresh();
      await loadStore({ silent: true });
      setNotice(t(`Uninstalled "${removedName}".`, `已卸载「${removedName}」。`));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setPackBusyId(null);
  };

  const resolveCardInstallState = (item: StoreCatalogItem) => {
    const cached = installStateByItemId.get(item.id);
    if (cached) return cached;
    const installedCloudLink = item.storeSlug
      ? (installedLinkBySlug.get(item.storeSlug) ?? null)
      : null;
    const installState = resolveStoreItemInstallState({
      item,
      installedPacks,
      installedCloudLink,
    });
    const installedBotId =
      item.kind !== "cluster"
        ? (Object.values(installState.matchingPack?.memberMap ?? {})[0]?.botId ??
          installState.installedCloudLink?.botId ??
          existingBotByName.get(item.name.trim().toLowerCase()) ??
          null)
        : (Object.values(installState.matchingPack?.memberMap ?? {})[0]?.botId ??
          installState.installedCloudLink?.botId ??
          null);
    return { ...installState, installedBotId };
  };

  const selectedInstallState = selectedItem ? resolveCardInstallState(selectedItem) : null;

  return (
    <View collapsable={false} style={{ flex: 1 }} className="flex-1 bg-screen">
      <AppBar
        title={t("AI App Store", "AI 应用商店")}
        onBack={() => {
          if (navigation.canGoBack()) navigation.goBack();
          else navigation.dispatch(StackActions.replace("Home"));
        }}
        actions={
          primaryEnv.isConnected
            ? [
                {
                  accessibilityLabel: t("Refresh Store", "刷新商城"),
                  icon: "arrow.clockwise",
                  onPress: () => void loadStore({ silent: true }),
                },
              ]
            : undefined
        }
        hideBottomBorder
      />

      {!primaryEnv.hasConnections || !primaryEnv.isConnected ? (
        <View className="flex-1 items-center justify-center px-4 pb-8">
          <HostConnectionState
            connecting={primaryEnv.isConnecting}
            host={primaryEnv.hasConnections ? primaryEnv.label : null}
            onManage={() => openSettings(navigation, "SettingsEnvironments")}
          />
        </View>
      ) : (
        <>
          {/* Search + Category / Source / Language Filters */}
          <View className="gap-2.5 border-b border-border-subtle px-3.5 pt-2 pb-3">
            <SearchField
              inputRef={searchInputRef}
              autoFocus={false}
              value={query}
              onChangeText={setQuery}
              placeholder={t("Search AI Apps, workflows, tools...", "搜索 AI 应用、场景或能力...")}
              accessibilityLabel={t("Search AI Apps", "搜索 AI 应用")}
              clearAccessibilityLabel={t("Clear search", "清空搜索")}
            />

            {/* Category Pills */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ flexGrow: 0 }}
              contentContainerClassName="gap-1.5"
            >
              {CATEGORY_OPTIONS.map((opt) => {
                const active = category === opt.value;
                return (
                  <Pressable
                    key={opt.value}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setCategory(opt.value);
                    }}
                    style={{ minHeight: 34 }}
                    className={cn(
                      "justify-center rounded-lg px-3",
                      active ? "bg-primary" : "bg-subtle",
                    )}
                  >
                    <Text
                      textRole="caption"
                      className={cn(
                        "font-t3-medium",
                        active ? "text-primary-foreground" : "text-foreground-muted",
                      )}
                    >
                      {t(opt.en, opt.zh)}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            {/* Updates + Publisher + Language Scope Controls */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ flexGrow: 0 }}
              contentContainerClassName="items-center gap-1.5"
            >
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: updatesOnly }}
                onPress={() => {
                  void Haptics.selectionAsync();
                  setUpdatesOnly((prev) => !prev);
                }}
                style={{ minHeight: 30 }}
                className={cn(
                  "flex-row items-center gap-1 rounded-lg border px-2.5",
                  updatesOnly
                    ? "border-primary bg-primary/12"
                    : updatableCount > 0
                      ? "border-amber-500/40 bg-amber-500/10"
                      : "border-border-subtle bg-card",
                )}
              >
                <SymbolView
                  name="arrow.up.circle"
                  size={12}
                  tintColorClassName={
                    updatesOnly
                      ? "accent-primary-text"
                      : updatableCount > 0
                        ? "accent-adaptive-amber-700-300"
                        : "accent-icon-muted"
                  }
                />
                <Text
                  textRole="micro"
                  className={cn(
                    "font-t3-medium",
                    updatesOnly
                      ? "text-primary-text"
                      : updatableCount > 0
                        ? "text-adaptive-amber-700-300"
                        : "text-foreground-muted",
                  )}
                >
                  {t("Updates", "待更新")}
                </Text>
                {updatableCount > 0 ? (
                  <View
                    className={cn(
                      "rounded-full px-1.5 py-0.5",
                      updatesOnly ? "bg-primary/20" : "bg-amber-500/20",
                    )}
                  >
                    <Text
                      textRole="micro"
                      className={cn(
                        "font-t3-semibold tabular-nums",
                        updatesOnly ? "text-primary-text" : "text-adaptive-amber-700-300",
                      )}
                    >
                      {updatableCount}
                    </Text>
                  </View>
                ) : null}
              </Pressable>

              <View className="mx-0.5 h-3.5 w-[1px] bg-border-subtle" />

              {PUBLISHER_OPTIONS.map((opt) => {
                const active = publisherFilter === opt.value;
                return (
                  <Pressable
                    key={opt.value}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setPublisherFilter(opt.value);
                    }}
                    style={{ minHeight: 30 }}
                    className={cn(
                      "justify-center rounded-lg border px-2.5",
                      active ? "border-primary bg-primary/12" : "border-border-subtle bg-card",
                    )}
                  >
                    <Text
                      textRole="micro"
                      className={cn(
                        "font-t3-medium",
                        active ? "text-primary-text" : "text-foreground-muted",
                      )}
                    >
                      {t(opt.en, opt.zh)}
                    </Text>
                  </Pressable>
                );
              })}

              <View className="mx-0.5 h-3.5 w-[1px] bg-border-subtle" />

              {(
                [
                  { value: "current", en: "Current Lang", zh: "当前语言" },
                  { value: "all", en: "All Langs", zh: "全部语言" },
                ] as const
              ).map((opt) => {
                const active = localeScope === opt.value;
                return (
                  <Pressable
                    key={opt.value}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setLocaleScope(opt.value);
                    }}
                    style={{ minHeight: 30 }}
                    className={cn(
                      "flex-row items-center gap-1 rounded-lg border px-2.5",
                      active ? "border-primary bg-primary/12" : "border-border-subtle bg-card",
                    )}
                  >
                    {opt.value === "current" ? (
                      <SymbolView
                        name="globe"
                        size={11}
                        tintColorClassName={active ? "accent-primary-text" : "accent-icon-muted"}
                      />
                    ) : null}
                    <Text
                      textRole="micro"
                      className={cn(
                        "font-t3-medium",
                        active ? "text-primary-text" : "text-foreground-muted",
                      )}
                    >
                      {t(opt.en, opt.zh)}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>

          <ScrollView
            className="flex-1"
            showsVerticalScrollIndicator={false}
            contentContainerClassName="gap-3.5 px-3.5 pt-3.5"
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 20 }}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={() => void loadStore({ silent: true })}
              />
            }
          >
            {/* Store Summary Header */}
            <View className="gap-1 px-1">
              <View className="flex-row flex-wrap items-center gap-2">
                <SymbolView name="storefront" size={18} tintColorClassName="accent-primary-text" />
                <Text textRole="headline" className="font-t3-bold text-foreground">
                  {t("AI App Store", "AI 应用商店")}
                </Text>
                <View className="rounded-md bg-subtle px-2 py-0.5">
                  <Text
                    textRole="micro"
                    className="font-t3-medium tabular-nums text-foreground-muted"
                  >
                    {t(
                      allItems.length === 1 ? "1 App" : `${allItems.length} Apps`,
                      `${allItems.length} 款应用`,
                    )}
                  </Text>
                </View>
                {clusterCount > 0 ? (
                  <View className="rounded-md bg-primary/12 px-2 py-0.5">
                    <Text
                      textRole="micro"
                      className="font-t3-medium tabular-nums text-primary-text"
                    >
                      {t(
                        clusterCount === 1 ? "1 Suite" : `${clusterCount} Suites`,
                        `${clusterCount} 套多角色`,
                      )}
                    </Text>
                  </View>
                ) : null}
              </View>
              <Text textRole="caption" className="text-foreground-muted">
                {t(
                  "Install ready-to-run AI Apps with workspaces, tables, and schedules.",
                  "一键安装带专属工作台、本地数据表与定时任务的 AI 应用。",
                )}
              </Text>
            </View>

            {updatableCount > 0 ? (
              <View className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 pt-3">
                <View className="flex-row items-center gap-2">
                  <SymbolView
                    name="arrow.up.circle"
                    size={16}
                    tintColorClassName="accent-adaptive-amber-700-300"
                  />
                  <Text
                    textRole="caption"
                    className="font-t3-semibold tabular-nums text-adaptive-amber-700-300"
                  >
                    {t("Updates", "待更新")} ({updatableCount})
                  </Text>
                </View>
                {pendingUpdates.map(({ item, installedVersion }) => (
                  <Pressable
                    key={item.id}
                    accessibilityRole="button"
                    onPress={() => setSelectedItemId(item.id)}
                    className="min-h-11 flex-row flex-wrap items-center gap-x-2 py-2 active:opacity-70"
                  >
                    <Text textRole="caption" className="mr-auto font-t3-semibold text-foreground">
                      {item.name}
                    </Text>
                    <Text textRole="caption" className="tabular-nums text-foreground-muted">
                      {installedVersion ? `v${installedVersion} → ` : null}v{item.version}
                    </Text>
                    <SymbolView
                      name="chevron.right"
                      size={14}
                      tintColorClassName="accent-icon-muted"
                    />
                  </Pressable>
                ))}
              </View>
            ) : null}

            {/* Feedback Banners */}
            {notice ? (
              <View className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5">
                <Text textRole="caption" className="text-adaptive-emerald-700-300">
                  {notice}
                </Text>
              </View>
            ) : null}

            {cloudStoreError ? (
              <View className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5">
                <Text textRole="caption" className="text-adaptive-amber-700-300">
                  {t(
                    `Cloud Store unavailable (${cloudStoreError}).`,
                    `云端应用商店暂不可达（${cloudStoreError}）。`,
                  )}
                </Text>
              </View>
            ) : null}

            {error ? (
              <View className="rounded-xl border border-red-500/35 bg-red-500/10 px-3.5 py-2.5">
                <Text textRole="caption" className="text-red-500">
                  {error}
                </Text>
              </View>
            ) : null}

            {/* Installed AI Apps Collapsible Card */}
            {installedPacks.length > 0 ? (
              <View className="overflow-hidden rounded-xl border border-border-subtle bg-card">
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setInstalledExpanded((prev) => !prev);
                  }}
                  className="flex-row items-center justify-between gap-2 px-3.5 py-3 active:opacity-75"
                >
                  <View className="flex-row items-center gap-2">
                    <SymbolView name="cube" size={16} tintColorClassName="accent-primary-text" />
                    <Text textRole="footnote" className="font-t3-semibold text-foreground">
                      {t(
                        `Installed AI Apps (${installedPacks.length})`,
                        `已安装的 AI 应用（${installedPacks.length}）`,
                      )}
                    </Text>
                  </View>
                  <View className="flex-row items-center gap-1">
                    <Text textRole="caption" className="text-foreground-muted">
                      {installedExpanded ? t("Hide", "收起") : t("Manage", "管理")}
                    </Text>
                    <SymbolView
                      name={installedExpanded ? "chevron.up" : "chevron.down"}
                      size={12}
                      tintColorClassName="accent-icon-muted"
                    />
                  </View>
                </Pressable>

                {installedExpanded ? (
                  <View className="gap-2.5 border-t border-border-subtle p-3">
                    {installedPacks.map((pack) => {
                      const memberCount = Object.keys(pack.memberMap).length;
                      const isBusy = packBusyId === pack.packInstanceId;
                      return (
                        <View
                          key={pack.packInstanceId}
                          className="gap-2 rounded-xl border border-border-subtle bg-screen p-3"
                        >
                          <View className="flex-row flex-wrap items-center gap-1.5">
                            <Text textRole="footnote" className="font-t3-semibold text-foreground">
                              {pack.name}
                            </Text>
                            <View className="rounded-md bg-subtle px-2 py-0.5">
                              <Text textRole="micro" className="tabular-nums text-foreground-muted">
                                v{pack.version}
                              </Text>
                            </View>
                            <View className="rounded-md bg-subtle px-2 py-0.5">
                              <Text textRole="micro" className="tabular-nums text-foreground-muted">
                                {t(`${memberCount} Bot`, `${memberCount} 成员`)}
                              </Text>
                            </View>
                            {pack.protectionMode === "store_protected" ? (
                              <View className="rounded-md bg-amber-500/15 px-2 py-0.5">
                                <Text textRole="micro" className="text-adaptive-amber-700-300">
                                  {t("Verified", "正版认证")}
                                </Text>
                              </View>
                            ) : null}
                          </View>

                          <View className="flex-row flex-wrap gap-1.5">
                            <Pressable
                              accessibilityRole="button"
                              disabled={isBusy}
                              onPress={() => void handleSmokeTest(pack)}
                              className="rounded-lg border border-border-subtle bg-card px-2.5 py-1.5 active:opacity-75"
                            >
                              <Text textRole="micro" className="font-t3-medium text-foreground">
                                {t("Health Check", "运行自检")}
                              </Text>
                            </Pressable>
                            {!pack.detached && pack.source === "cloud" ? (
                              <Pressable
                                accessibilityRole="button"
                                disabled={isBusy}
                                onPress={() => void handleOpenUpdatePlan(pack)}
                                className="rounded-lg border border-border-subtle bg-card px-2.5 py-1.5 active:opacity-75"
                              >
                                <Text textRole="micro" className="font-t3-medium text-foreground">
                                  {t("Check Update", "检查更新")}
                                </Text>
                              </Pressable>
                            ) : null}
                            {pack.rollbackSnapshots.length > 0 ? (
                              <Pressable
                                accessibilityRole="button"
                                disabled={isBusy}
                                onPress={() => void handleRollback(pack)}
                                className="rounded-lg border border-border-subtle bg-card px-2.5 py-1.5 active:opacity-75"
                              >
                                <Text textRole="micro" className="font-t3-medium text-foreground">
                                  {t("Restore", "恢复旧版")}
                                </Text>
                              </Pressable>
                            ) : null}
                            <Pressable
                              accessibilityRole="button"
                              disabled={isBusy}
                              onPress={() => void handleOpenUninstall(pack)}
                              className="rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 active:opacity-75"
                            >
                              <Text textRole="micro" className="font-t3-medium text-red-500">
                                {t("Uninstall", "卸载")}
                              </Text>
                            </Pressable>
                          </View>
                        </View>
                      );
                    })}
                  </View>
                ) : null}
              </View>
            ) : null}

            {/* Catalog List */}
            {loading && allItems.length === 0 ? (
              <View className="items-center justify-center gap-3 py-16">
                <AppActivityIndicator />
                <Text textRole="caption" className="text-foreground-muted">
                  {t("Loading AI App Store...", "正在加载 AI 应用商店...")}
                </Text>
              </View>
            ) : filtered.length === 0 ? (
              <View className="items-center gap-3 py-10">
                <EmptyState
                  variant="plain"
                  title={
                    updatesOnly
                      ? updatableCount === 0
                        ? t("All Apps Up to Date", "暂无待更新的应用")
                        : t("No Matching Pending Updates", "当前筛选下暂无待更新应用")
                      : localeScope === "current" && allItems.length > 0 && localeMatchedCount === 0
                        ? t("No Apps in Current Language", "当前语言下暂无应用")
                        : t("No Matching AI Apps", "暂无匹配的 AI 应用")
                  }
                  detail={
                    updatesOnly
                      ? updatableCount === 0
                        ? t(
                            "All installed AI Apps are already on the latest version.",
                            "已安装的 AI 应用均已是最新版本。",
                          )
                        : t(
                            "Try clearing the search query or switching category filters.",
                            "试试清空搜索词或切换分类筛选查看待更新应用。",
                          )
                      : allItems.length === 0
                        ? t(
                            "Published apps from the Botvis Store will appear here.",
                            "Botvis 商城中已发布的 AI 应用会展示在这里。",
                          )
                        : t(
                            "Try adjusting your search or filters.",
                            "试试切换分类筛选或搜索关键词。",
                          )
                  }
                />
                {updatesOnly && updatableCount > 0 ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    icon="arrow.up.circle"
                    label={t(
                      `Show All Pending Updates (${updatableCount})`,
                      `查看全部待更新应用（${updatableCount}）`,
                    )}
                    onPress={() => {
                      setCategory("all");
                      setPublisherFilter("all");
                      setQuery("");
                    }}
                  />
                ) : updatesOnly ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    label={t("Show All Apps", "查看全部应用")}
                    onPress={() => setUpdatesOnly(false)}
                  />
                ) : localeScope === "current" && allItems.length > localeMatchedCount ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    icon="globe"
                    label={t(
                      `Show All Languages (${allItems.length})`,
                      `查看全部语言应用（${allItems.length}）`,
                    )}
                    onPress={() => setLocaleScope("all")}
                  />
                ) : null}
              </View>
            ) : (
              <View className="gap-3.5">
                {filtered.map((item) => {
                  const publisherType = resolveStorePublisherType(item);
                  const installState = resolveCardInstallState(item);
                  const { matchingPack, installedBotId, hasUpdate, updateTarget } = installState;
                  const isCluster = item.kind === "cluster";
                  const clusterMembers = item.clusterMembers ?? [];
                  const posterUrl =
                    item.demoVideo?.posterUrl && !failedPosterIds.has(item.id)
                      ? item.demoVideo.posterUrl
                      : null;
                  const highlights = item.highlights.map(formatCardHighlightText).slice(0, 3);
                  const visibleCaps = (item.linkedCapabilities ?? []).slice(0, 3);
                  const extraCapCount = Math.max(
                    0,
                    (item.linkedCapabilities ?? []).length - visibleCaps.length,
                  );
                  const isBusy =
                    installingId === item.id ||
                    (matchingPack !== null && packBusyId === matchingPack.packInstanceId);

                  return (
                    <Pressable
                      key={item.id}
                      accessibilityRole="button"
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setSelectedItemId(item.id);
                      }}
                      className={cn(
                        "overflow-hidden rounded-xl border bg-card active:opacity-95",
                        hasUpdate
                          ? "border-amber-500/70"
                          : isCluster
                            ? "border-primary/30"
                            : "border-border-subtle",
                      )}
                    >
                      {hasUpdate ? (
                        <View className="flex-row items-center gap-2 bg-amber-500/15 px-3 py-2">
                          <SymbolView
                            name="arrow.up.circle"
                            size={16}
                            tintColorClassName="accent-adaptive-amber-700-300"
                          />
                          <Text
                            textRole="caption"
                            numberOfLines={1}
                            className="flex-1 font-t3-semibold text-adaptive-amber-700-300"
                          >
                            {item.name}
                          </Text>
                          <Text
                            textRole="caption"
                            className="font-t3-semibold tabular-nums text-adaptive-amber-700-300"
                          >
                            {t(`v${item.version} Ready`, `可更新 v${item.version}`)}
                          </Text>
                        </View>
                      ) : null}
                      {/* Optional Poster Banner */}
                      {posterUrl ? (
                        <View className="relative h-40 w-full overflow-hidden border-b border-border-subtle bg-subtle">
                          <Image
                            source={{ uri: posterUrl }}
                            contentFit="cover"
                            style={{ width: "100%", height: "100%" }}
                            onError={() => markPosterFailed(item.id)}
                          />
                          <View className="absolute top-3 left-3 rounded-md bg-black/70 px-2 py-0.5">
                            <Text textRole="micro" className="font-t3-semibold text-white">
                              {publisherType === "official"
                                ? t("Official", "官方出品")
                                : t("Certified Dev", "认证开发者")}
                            </Text>
                          </View>
                        </View>
                      ) : null}

                      <View className="gap-3 p-4">
                        {/* Card Header: Avatar + Title/Role + Pill CTA */}
                        <View className="flex-row items-center gap-3">
                          {isCluster && clusterMembers.length > 0 ? (
                            <View className="flex-row items-center">
                              {clusterMembers.slice(0, 3).map((member, idx) => (
                                <View
                                  key={member.templateId}
                                  style={idx > 0 ? { marginLeft: -8 } : undefined}
                                  className="rounded-xl border-2 border-card"
                                >
                                  <BotvisMobileBotAvatar
                                    avatar={member.avatar}
                                    botId={member.templateId}
                                    size={34}
                                  />
                                </View>
                              ))}
                            </View>
                          ) : (
                            <BotvisMobileBotAvatar
                              avatar={item.avatar}
                              botId={item.id}
                              size={46}
                              storeApp
                            />
                          )}

                          <View className="min-w-0 flex-1 gap-0.5">
                            <Text
                              textRole="footnote"
                              numberOfLines={1}
                              className="font-t3-bold text-foreground"
                            >
                              {item.name}
                            </Text>
                            <Text
                              textRole="micro"
                              numberOfLines={1}
                              className="text-foreground-muted"
                            >
                              {isCluster
                                ? t(
                                    `Multi-Role Suite · ${clusterMembers.length} Roles`,
                                    `多角色套件 · ${clusterMembers.length} 角色`,
                                  )
                                : item.customRoleLabel}
                            </Text>
                          </View>

                          <Pressable
                            accessibilityRole="button"
                            disabled={isBusy}
                            onPress={(e) => {
                              e.stopPropagation();
                              void Haptics.selectionAsync();
                              if (hasUpdate && updateTarget) {
                                void handleDirectUpdateItem(item, installState);
                                return;
                              }
                              if (installedBotId) {
                                void openInstalledBotChat(installedBotId);
                                return;
                              }
                              setSelectedItemId(item.id);
                            }}
                            style={{ minHeight: 34 }}
                            className={cn(
                              "shrink-0 items-center justify-center rounded-lg px-3.5",
                              installedBotId && !hasUpdate ? "bg-subtle" : "bg-primary",
                            )}
                          >
                            <Text
                              textRole="caption"
                              className={cn(
                                "font-t3-semibold",
                                installedBotId && !hasUpdate
                                  ? "text-foreground"
                                  : "text-primary-foreground",
                              )}
                            >
                              {isBusy
                                ? hasUpdate
                                  ? t("Updating...", "更新中")
                                  : t("...", "处理中")
                                : hasUpdate
                                  ? t("Update", "更新")
                                  : installedBotId
                                    ? t("Open", "打开")
                                    : t("Get", "获取")}
                            </Text>
                          </Pressable>
                        </View>

                        {/* Description */}
                        <Text
                          textRole="caption"
                          numberOfLines={2}
                          className="leading-relaxed text-foreground-muted"
                        >
                          {item.description}
                        </Text>

                        {/* Highlights */}
                        {highlights.length > 0 ? (
                          <View className="gap-1.5 border-t border-border-subtle pt-2.5">
                            {highlights.map((hl) => (
                              <View key={hl} className="flex-row items-center gap-1.5">
                                <SymbolView
                                  name="checkmark.circle.fill"
                                  size={13}
                                  tintColorClassName="accent-adaptive-emerald-600-400"
                                />
                                <Text
                                  textRole="micro"
                                  numberOfLines={1}
                                  className="min-w-0 flex-1 text-foreground"
                                >
                                  {hl}
                                </Text>
                              </View>
                            ))}
                          </View>
                        ) : null}

                        {/* Badges Footer */}
                        <View className="flex-row flex-wrap items-center gap-1.5">
                          {!posterUrl ? (
                            <View className="rounded-md bg-primary/12 px-2 py-0.5">
                              <Text textRole="micro" className="font-t3-medium text-primary-text">
                                {publisherType === "official"
                                  ? t("Official", "官方出品")
                                  : t("Certified Dev", "认证开发者")}
                              </Text>
                            </View>
                          ) : null}
                          {installedBotId && !hasUpdate ? (
                            <View className="rounded-md bg-emerald-500/15 px-2 py-0.5">
                              <Text
                                textRole="micro"
                                className="font-t3-medium text-adaptive-emerald-700-300"
                              >
                                {t("Installed", "已安装")}
                              </Text>
                            </View>
                          ) : null}
                          {visibleCaps.map((cap) => {
                            const meta = BOT_STORE_CAPABILITY_META[cap];
                            return (
                              <View key={cap} className="rounded-md bg-subtle px-2 py-0.5">
                                <Text textRole="micro" className="text-foreground-muted">
                                  {meta ? t(meta.en, meta.zh) : cap}
                                </Text>
                              </View>
                            );
                          })}
                          {extraCapCount > 0 ? (
                            <View className="rounded-md bg-subtle px-2 py-0.5">
                              <Text textRole="micro" className="tabular-nums text-foreground-muted">
                                +{extraCapCount}
                              </Text>
                            </View>
                          ) : null}
                          <View className="rounded-md bg-subtle px-2 py-0.5">
                            <Text textRole="micro" className="text-foreground-muted">
                              {formatStoreLocalesLabel(item.availableLocales, uiLocale)}
                            </Text>
                          </View>
                        </View>

                        {/* Meta Row */}
                        <View className="flex-row items-center justify-between border-t border-border-subtle pt-2">
                          <Text textRole="micro" className="text-foreground-muted">
                            {item.authorName} · v{item.version}
                          </Text>
                          <Text textRole="micro" className="text-foreground-muted">
                            {t(
                              item.installCount === 1
                                ? "1 install"
                                : `${item.installCount} installs`,
                              `${item.installCount} 次安装`,
                            )}
                          </Text>
                        </View>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            )}
          </ScrollView>
        </>
      )}

      {/* Detail & Install Sheet */}
      <BotStoreDetailSheet
        visible={selectedItem !== null}
        environmentId={environmentId}
        item={selectedItem}
        cloudListing={selectedCloudListing}
        accountConnected={accountConnected}
        installedBotId={selectedInstallState?.installedBotId ?? null}
        hasUpdate={selectedInstallState?.hasUpdate ?? false}
        installing={selectedItem !== null && installingId === selectedItem.id}
        updating={Boolean(
          selectedItem &&
          selectedInstallState?.hasUpdate &&
          (installingId === selectedItem.id ||
            (selectedInstallState.matchingPack !== null &&
              packBusyId === selectedInstallState.matchingPack.packInstanceId)),
        )}
        onClose={() => setSelectedItemId(null)}
        onInstall={handleInstallItem}
        onRefreshAccountStatus={refreshAccountStatus}
        onOpenInstalledBot={(botId) => void openInstalledBotChat(botId)}
        onOpenConnectors={() => (navigation as any).navigate("Connectors")}
        onOpenDataHub={() => (navigation as any).navigate("DataHub")}
        onTriggerUpdate={
          selectedItem && selectedInstallState?.hasUpdate && selectedInstallState.updateTarget
            ? () => void handleDirectUpdateItem(selectedItem, selectedInstallState)
            : undefined
        }
        onReportInstallError={(listingId) => {
          setSelectedItemId(null);
          setReportListingId(listingId);
        }}
      />

      {/* Smoke Test Result Modal */}
      <Modal
        visible={smokeResult !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setSmokeResult(null)}
      >
        <SafeAreaProvider style={{ flex: 1 }}>
          <View className="flex-1 justify-end bg-backdrop">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Close", "关闭")}
              className="flex-1"
              onPress={() => setSmokeResult(null)}
            />
            <View className="max-h-[80%] w-full shrink overflow-hidden rounded-t-3xl border-t border-border bg-sheet-solid">
              <SafeAreaView edges={["bottom", "left", "right"]} style={{ flexShrink: 1 }}>
                <View className="flex-row items-center justify-between border-b border-border-subtle px-4 py-3.5">
                  <Text textRole="headline" className="font-t3-bold text-foreground">
                    {t("App Health Check", "应用运行自检")} · {smokeResult?.packName}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setSmokeResult(null)}
                    className="size-8 items-center justify-center rounded-full bg-subtle"
                  >
                    <SymbolView name="xmark" size={14} tintColorClassName="accent-icon" />
                  </Pressable>
                </View>
                <ScrollView contentContainerClassName="gap-2.5 p-4">
                  {smokeResult?.result.steps.map((step) => (
                    <View
                      key={step.id}
                      className="gap-1 rounded-xl border border-border-subtle bg-card p-3"
                    >
                      <View className="flex-row items-center justify-between">
                        <Text textRole="footnote" className="font-t3-semibold text-foreground">
                          {step.label}
                        </Text>
                        <Text
                          textRole="micro"
                          className={cn(
                            "font-t3-bold uppercase",
                            step.status === "pass"
                              ? "text-adaptive-emerald-700-300"
                              : step.status === "warn"
                                ? "text-adaptive-amber-700-300"
                                : "text-red-500",
                          )}
                        >
                          {step.status}
                        </Text>
                      </View>
                      <Text textRole="caption" className="text-foreground-muted">
                        {step.detail}
                      </Text>
                    </View>
                  ))}
                  <Button
                    fullWidth
                    tone="primary"
                    label={t("Done", "完成")}
                    onPress={() => setSmokeResult(null)}
                  />
                </ScrollView>
              </SafeAreaView>
            </View>
          </View>
        </SafeAreaProvider>
      </Modal>

      {/* Smart Update Confirmation Modal */}
      <Modal
        visible={updateModal !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setUpdateModal(null)}
      >
        <SafeAreaProvider style={{ flex: 1 }}>
          <View className="flex-1 justify-end bg-backdrop">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Close", "关闭")}
              className="flex-1"
              onPress={() => setUpdateModal(null)}
            />
            <View className="max-h-[82%] w-full shrink overflow-hidden rounded-t-3xl border-t border-border bg-sheet-solid">
              <SafeAreaView edges={["bottom", "left", "right"]} style={{ flexShrink: 1 }}>
                <View className="flex-row items-center justify-between border-b border-border-subtle px-4 py-3.5">
                  <Text textRole="headline" className="font-t3-bold text-foreground">
                    {t("Update App", "更新应用")} · {updateModal?.pack.name}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setUpdateModal(null)}
                    className="size-8 items-center justify-center rounded-full bg-subtle"
                  >
                    <SymbolView name="xmark" size={14} tintColorClassName="accent-icon" />
                  </Pressable>
                </View>
                {updateModal ? (
                  <ScrollView contentContainerClassName="gap-3 p-4">
                    <View className="gap-1 rounded-xl border border-border-subtle bg-card p-3">
                      <Text textRole="footnote" className="font-t3-semibold text-foreground">
                        v{updateModal.plan.currentVersion} → v{updateModal.plan.targetVersion}
                      </Text>
                      <Text textRole="caption" className="text-foreground-muted">
                        {updateModal.plan.conflicts.length > 0
                          ? t(
                              `${updateModal.plan.autoMergedSectionsCount} item(s) ready · ${updateModal.plan.conflicts.length} change(s) to merge`,
                              `已自动准备 ${updateModal.plan.autoMergedSectionsCount} 项内容更新 · ${updateModal.plan.conflicts.length} 项将合并保留`,
                            )
                          : t(
                              `${updateModal.plan.autoMergedSectionsCount} item(s) ready with no conflicts`,
                              `已自动准备 ${updateModal.plan.autoMergedSectionsCount} 项内容更新，无冲突可直接更新`,
                            )}
                      </Text>
                      {updateModal.plan.conflicts.length > 0 ? (
                        <Text textRole="micro" className="text-adaptive-amber-700-300">
                          {t(
                            "Your personal settings and the new version will both be preserved, with an automatic backup so you can restore anytime.",
                            "更新时会同时保留你的个人设置与新版内容，并自动备份旧版本，随时可恢复。",
                          )}
                        </Text>
                      ) : null}
                    </View>

                    {updateModal.plan.structuralChanges.requiresExplicitConfirm ? (
                      <View className="flex-row items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3">
                        <Text textRole="caption" className="flex-1 text-foreground">
                          {t(
                            "Confirm new version changes (new permissions, tools, or assistant roles).",
                            "确认新版变更（包含新增权限、工具连接或助手成员）。",
                          )}
                        </Text>
                        <Switch value={confirmStructural} onValueChange={setConfirmStructural} />
                      </View>
                    ) : null}

                    <Button
                      fullWidth
                      tone="primary"
                      loading={packBusyId === updateModal.pack.packInstanceId}
                      disabled={
                        updateModal.plan.structuralChanges.requiresExplicitConfirm &&
                        !confirmStructural
                      }
                      label={t("Update Now", "立即更新")}
                      onPress={() => void handleApplyUpdate()}
                    />
                  </ScrollView>
                ) : null}
              </SafeAreaView>
            </View>
          </View>
        </SafeAreaProvider>
      </Modal>

      {/* Clean Uninstall Confirmation Modal */}
      <Modal
        visible={uninstallPlan !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setUninstallPlan(null)}
      >
        <SafeAreaProvider style={{ flex: 1 }}>
          <View className="flex-1 justify-end bg-backdrop">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Close", "关闭")}
              className="flex-1"
              onPress={() => setUninstallPlan(null)}
            />
            <View className="max-h-[82%] w-full shrink overflow-hidden rounded-t-3xl border-t border-border bg-sheet-solid">
              <SafeAreaView edges={["bottom", "left", "right"]} style={{ flexShrink: 1 }}>
                <View className="flex-row items-center justify-between border-b border-border-subtle px-4 py-3.5">
                  <Text textRole="headline" className="font-t3-bold text-foreground">
                    {t("Uninstall AI App", "卸载 AI 应用")} · {uninstallPlan?.packName}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setUninstallPlan(null)}
                    className="size-8 items-center justify-center rounded-full bg-subtle"
                  >
                    <SymbolView name="xmark" size={14} tintColorClassName="accent-icon" />
                  </Pressable>
                </View>
                {uninstallPlan ? (
                  <ScrollView contentContainerClassName="gap-3 p-4">
                    <View className="gap-1 rounded-xl border border-border-subtle bg-card p-3">
                      <Text textRole="caption" className="text-foreground">
                        {t(
                          `Removes ${uninstallPlan.botIds.length} Bot(s), ${uninstallPlan.scheduleCount} schedule(s), ${uninstallPlan.quickCommandCount} quick command(s).`,
                          `将移除 ${uninstallPlan.botIds.length} 个 Bot、${uninstallPlan.scheduleCount} 个定时任务、${uninstallPlan.quickCommandCount} 个快捷指令。`,
                        )}
                      </Text>
                      <Text textRole="micro" className="text-foreground-muted">
                        {t("App Data Size: ", "数据目录大小：")}
                        {formatBytes(uninstallPlan.dataDirBytes)} ·{" "}
                        {t(
                          `${uninstallPlan.memoryCount} memories`,
                          `${uninstallPlan.memoryCount} 条记忆`,
                        )}
                      </Text>
                    </View>

                    <View className="flex-row items-center justify-between gap-3 rounded-xl border border-border-subtle bg-card p-3">
                      <View className="min-w-0 flex-1">
                        <Text textRole="caption" className="font-t3-medium text-foreground">
                          {t("Permanently purge data directory", "彻底删除本地数据目录")}
                        </Text>
                        <Text textRole="micro" className="text-foreground-muted">
                          {t("Off = safely move to backup", "关闭则自动备份保留")}
                        </Text>
                      </View>
                      <Switch
                        value={purgeDataOnUninstall}
                        onValueChange={setPurgeDataOnUninstall}
                      />
                    </View>

                    <View className="flex-row items-center justify-between gap-3 rounded-xl border border-border-subtle bg-card p-3">
                      <View className="min-w-0 flex-1">
                        <Text textRole="caption" className="font-t3-medium text-foreground">
                          {t("Permanently purge app memories", "彻底删除应用记忆")}
                        </Text>
                        <Text textRole="micro" className="text-foreground-muted">
                          {t("Off = keep backup copy", "关闭则保留记忆备份")}
                        </Text>
                      </View>
                      <Switch
                        value={purgeMemoryOnUninstall}
                        onValueChange={setPurgeMemoryOnUninstall}
                      />
                    </View>

                    <Button
                      fullWidth
                      tone="danger"
                      loading={packBusyId === uninstallPlan.packInstanceId}
                      label={t("Confirm Uninstall", "确认卸载")}
                      onPress={() => void handleConfirmUninstall()}
                    />
                  </ScrollView>
                ) : null}
              </SafeAreaView>
            </View>
          </View>
        </SafeAreaProvider>
      </Modal>

      {/* Install Error Diagnostics Sheet */}
      <AppDiagnosticsSheet
        visible={reportListingId !== null}
        mode="report"
        environmentId={environmentId}
        listingId={reportListingId ?? undefined}
        onClose={() => setReportListingId(null)}
      />
    </View>
  );
}
