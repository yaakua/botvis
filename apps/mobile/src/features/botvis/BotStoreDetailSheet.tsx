import {
  BOT_STORE_CAPABILITY_META,
  buildDefaultStoreSlotBindings,
  describeStoreSlotBindingSummary,
  extractCloudListingDetailMeta,
  formatCardHighlightText,
  formatStoreLocalesLabel,
  isBotStoreAuthRequiredError,
  isStoreOfficialGatewaySlotKey,
  normalizeCloudListingToStoreItem,
  parseStoreOverviewBlocks,
  requiresBotvisAccountLoginForStoreInstall,
  resolveStoreProtectionMode,
  resolveStorePublisherType,
  type StoreCatalogItem,
  type storeAppSummary,
} from "@t3tools/client-runtime/bot-store";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, Switch, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { uuidv4 } from "../../lib/uuid";
import { botvisMobileApi } from "./api";
import type {
  MobileBotPackCapabilitySlotBinding,
  MobileBotPackPreflightReport,
  MobileCloudBotStoreListing,
  MobileCloudBotStoreVersion,
} from "./botStore.types";
import { BotvisMobileBotAvatar } from "./BotvisMobileBotAvatar";
import { useBotvisMobileLocale, useBotvisMobileText } from "./i18n";

interface StoreDetailProps {
  readonly visible: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly item: StoreCatalogItem | null;
  readonly cloudListing: MobileCloudBotStoreListing | null;
  readonly accountConnected: boolean;
  readonly installedBotId: string | null;
  readonly hasUpdate: boolean;
  readonly installing: boolean;
  readonly updating?: boolean | undefined;
  readonly onClose: () => void;
  readonly onInstall: (
    item: StoreCatalogItem,
    options: {
      readonly acceptPermissions: boolean;
      readonly allowIncompatibleOs: boolean;
      readonly enableAppTelemetry: boolean;
      readonly attemptId: string;
      readonly slotBindings: Readonly<Record<string, MobileBotPackCapabilitySlotBinding>>;
    },
  ) => Promise<void>;
  readonly onRefreshAccountStatus?: (() => Promise<boolean>) | undefined;
  readonly onOpenInstalledBot: (botId: string) => void;
  readonly onOpenConnectors?: (() => void) | undefined;
  readonly onOpenDataHub?: (() => void) | undefined;
  readonly onTriggerUpdate?: (() => void) | undefined;
  readonly onReportInstallError?: ((listingId: string) => void) | undefined;
}

type DetailTabId = "overview" | "capabilities" | "security";

const OS_LABELS: Readonly<Record<string, string>> = {
  darwin: "macOS",
  win32: "Windows",
  linux: "Linux",
};

const TIER_LABELS: Readonly<Record<string, { readonly en: string; readonly zh: string }>> = {
  reasoning: { en: "Reasoning Tier", zh: "推理档模型 (Reasoning)" },
  coding: { en: "Coding Tier", zh: "编程档模型 (Coding)" },
  fast: { en: "Fast Tier", zh: "极速档模型 (Fast)" },
};

function formatShortDate(iso?: string | null): string {
  if (!iso) return "-";
  const trimmed = iso.trim();
  return trimmed.length >= 10 ? trimmed.slice(0, 10) : trimmed;
}

function StoreOverviewContent(props: {
  readonly text: string | null | undefined;
  readonly muted?: boolean | undefined;
}) {
  const blocks = useMemo(() => parseStoreOverviewBlocks(props.text), [props.text]);
  if (blocks.length === 0) return null;
  const textClass = props.muted
    ? "leading-relaxed text-foreground-muted"
    : "leading-relaxed text-foreground";
  return (
    <View className="gap-2.5">
      {blocks.map((block) =>
        block.kind === "bullet" ? (
          <View key={block.key} className="flex-row items-start gap-2.5">
            <View className="mt-[7px] size-1.5 shrink-0 rounded-full bg-primary" />
            <Text textRole="footnote" className={cn("min-w-0 flex-1", textClass)}>
              {block.text}
            </Text>
          </View>
        ) : (
          <Text key={block.key} textRole="footnote" className={textClass}>
            {block.text}
          </Text>
        ),
      )}
    </View>
  );
}

export type BotStoreDetailSheetProps =
  | (StoreDetailProps & { readonly chatDetails?: never })
  | (Pick<StoreDetailProps, "visible" | "environmentId" | "cloudListing" | "onClose"> &
      Partial<StoreDetailProps> & {
        readonly chatDetails: {
          readonly summary: ReturnType<typeof storeAppSummary>;
          readonly versions: readonly MobileCloudBotStoreVersion[];
          readonly fallback: React.ReactNode;
        };
      });

export function BotStoreDetailSheet(props: BotStoreDetailSheetProps) {
  const {
    chatDetails,
    visible,
    environmentId,
    item,
    cloudListing,
    accountConnected = false,
    installedBotId,
    hasUpdate,
    installing,
    updating = false,
    onClose,
    onInstall,
    onRefreshAccountStatus,
    onOpenInstalledBot,
    onOpenConnectors,
    onOpenDataHub,
    onTriggerUpdate,
    onReportInstallError,
  } = props;
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const uiLocale: "en" | "zh" = locale === "zh" ? "zh" : "en";

  const [activeTab, setActiveTab] = useState<DetailTabId>("overview");
  const [posterFailed, setPosterFailed] = useState(false);
  const [detailListing, setDetailListing] = useState<MobileCloudBotStoreListing | null>(null);
  const [loadedVersions, setVersions] = useState<ReadonlyArray<MobileCloudBotStoreVersion>>([]);
  const versions = chatDetails?.versions ?? loadedVersions;
  const [preflight, setPreflight] = useState<MobileBotPackPreflightReport | null>(null);
  const [checkingPreflight, setCheckingPreflight] = useState(false);
  const [preflightError, setPreflightError] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [permissionsAccepted, setPermissionsAccepted] = useState(true);
  const [allowIncompatibleOs, setAllowIncompatibleOs] = useState(false);
  const [enableAppTelemetry, setEnableAppTelemetry] = useState(true);
  const [slotBindings, setSlotBindings] = useState<
    Record<string, MobileBotPackCapabilitySlotBinding>
  >({});
  const [editingSlotKey, setEditingSlotKey] = useState<string | null>(null);
  const [installingDepId, setInstallingDepId] = useState<string | null>(null);
  const [depInstallNotice, setDepInstallNotice] = useState<string | null>(null);
  const [checkingAccount, setCheckingAccount] = useState(false);
  const [accountCheckHint, setAccountCheckHint] = useState<string | null>(null);
  const [installErrorIsAuth, setInstallErrorIsAuth] = useState(false);

  const loadDetailAndPreflight = useCallback(
    async (envId: EnvironmentId, target: StoreCatalogItem) => {
      setCheckingPreflight(true);
      setPreflightError(null);
      setInstallError(null);

      const detailPromise = target.storeSlug
        ? botvisMobileApi.getCloudBotStoreListing(envId, target.storeSlug).catch(() => null)
        : Promise.resolve(null);
      const preflightPromise = botvisMobileApi
        .preflightBotPack(
          envId,
          target.source === "cloud" && target.storeSlug
            ? { cloudSlug: target.storeSlug }
            : { templateId: target.id },
        )
        .catch((err) => {
          setPreflightError(err instanceof Error ? err.message : String(err));
          return null;
        });

      const [detailRes, pf] = await Promise.all([detailPromise, preflightPromise]);
      if (detailRes) {
        setDetailListing(detailRes.listing);
        setVersions(detailRes.versions);
      }
      if (pf) {
        setPreflight(pf);
        setSlotBindings((prev) => ({
          ...buildDefaultStoreSlotBindings(pf.capabilitySlots, uiLocale),
          ...prev,
        }));
      }
      setCheckingPreflight(false);
    },
    [uiLocale],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches full detail and live preflight when sheet opens for an app
  useEffect(() => {
    if (chatDetails || !visible || !environmentId || !item) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      setActiveTab("overview");
      setPosterFailed(false);
      setDetailListing(cloudListing);
      setVersions([]);
      setPreflight(null);
      setPermissionsAccepted(true);
      setAllowIncompatibleOs(false);
      setEnableAppTelemetry(false);
      setSlotBindings({});
      setEditingSlotKey(null);
      setInstallingDepId(null);
      setDepInstallNotice(null);
      setAccountCheckHint(null);
      setInstallErrorIsAuth(false);
      void loadDetailAndPreflight(environmentId, item);
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [chatDetails, cloudListing, environmentId, item, loadDetailAndPreflight, visible]);

  const readOnly = Boolean(chatDetails);
  const effectiveItem = useMemo(() => {
    if (readOnly)
      return cloudListing ? normalizeCloudListingToStoreItem(cloudListing, uiLocale) : null;
    if (!item) return null;
    if (detailListing) {
      return normalizeCloudListingToStoreItem(detailListing, uiLocale);
    }
    return item;
  }, [readOnly, cloudListing, detailListing, item, uiLocale]);

  const detailMeta = useMemo(
    () => extractCloudListingDetailMeta(detailListing ?? cloudListing),
    [cloudListing, detailListing],
  );

  const defaultSlotBindings = useMemo(
    () => buildDefaultStoreSlotBindings(preflight?.capabilitySlots ?? [], uiLocale),
    [preflight?.capabilitySlots, uiLocale],
  );

  const effectiveSlotBindings = useMemo(
    () => ({
      ...defaultSlotBindings,
      ...slotBindings,
    }),
    [defaultSlotBindings, slotBindings],
  );

  const handleInstallDependency = async (depId: string) => {
    if (!environmentId || !effectiveItem || installingDepId) return;
    void Haptics.selectionAsync();
    const targetSlug = effectiveItem.storeSlug || effectiveItem.id;
    const fallbackSuccess = t("Dependency installed on host.", "主机依赖安装完成。");
    const fallbackFailure = t("Dependency install did not succeed.", "主机依赖安装未成功。");
    setInstallingDepId(depId);
    setDepInstallNotice(null);
    let noticeText: string | null = null;
    try {
      const res = await botvisMobileApi.installBotTemplateDependency(
        environmentId,
        targetSlug,
        depId,
      );
      if (res.message) {
        noticeText = res.message;
      } else if (res.ok) {
        noticeText = fallbackSuccess;
      } else {
        noticeText = fallbackFailure;
      }
      setDepInstallNotice(noticeText);
      await loadDetailAndPreflight(environmentId, effectiveItem);
    } catch (err) {
      setDepInstallNotice(err instanceof Error ? err.message : String(err));
    }
    setInstallingDepId(null);
  };

  const requiresLoginToInstall = requiresBotvisAccountLoginForStoreInstall({
    source: effectiveItem?.source,
    storeSlug: effectiveItem?.storeSlug,
    accountConnected,
  });

  const handleRefreshAccount = async () => {
    if (!onRefreshAccountStatus || checkingAccount) return;
    void Haptics.selectionAsync();
    setCheckingAccount(true);
    setAccountCheckHint(null);
    let connected = false;
    try {
      connected = await onRefreshAccountStatus();
    } catch {
      connected = false;
    }
    if (connected) {
      setInstallError(null);
      setInstallErrorIsAuth(false);
      if (environmentId && effectiveItem) {
        void loadDetailAndPreflight(environmentId, effectiveItem);
      }
    } else {
      setAccountCheckHint(
        t(
          "Still not signed in on the connected host. Sign in under Settings → Account first.",
          "已连接主机尚未登录 Botvis 账号，请先在桌面端/网页端「设置 → 账号」登录后再刷新。",
        ),
      );
    }
    setCheckingAccount(false);
  };

  const canInstallNow = useMemo(() => {
    if (!effectiveItem || checkingPreflight || installing || requiresLoginToInstall) return false;
    if (!permissionsAccepted) return false;
    if (preflight && !preflight.osCompatible && !allowIncompatibleOs) return false;
    return true;
  }, [
    allowIncompatibleOs,
    checkingPreflight,
    effectiveItem,
    installing,
    permissionsAccepted,
    preflight,
    requiresLoginToInstall,
  ]);

  const handleConfirmInstall = async () => {
    if (!onInstall || !effectiveItem || !canInstallNow) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setInstallError(null);
    setInstallErrorIsAuth(false);
    try {
      await onInstall(effectiveItem, {
        acceptPermissions: permissionsAccepted,
        allowIncompatibleOs,
        enableAppTelemetry,
        attemptId: uuidv4(),
        slotBindings: effectiveSlotBindings,
      });
    } catch (err) {
      setInstallErrorIsAuth(isBotStoreAuthRequiredError(err));
      setInstallError(err instanceof Error ? err.message : String(err));
    }
  };

  const summaryText = effectiveItem?.description.trim() ?? "";
  const overviewText = effectiveItem?.overview.trim() ?? "";
  const hasDistinctOverview = Boolean(overviewText && overviewText !== summaryText);
  const publisherType = effectiveItem ? resolveStorePublisherType(effectiveItem) : "official";
  const isProtected = effectiveItem
    ? resolveStoreProtectionMode(effectiveItem) === "store_protected"
    : false;
  const posterUrl =
    effectiveItem?.demoVideo?.posterUrl && !posterFailed ? effectiveItem.demoVideo.posterUrl : null;
  const isCluster = effectiveItem?.kind === "cluster";
  const clusterMembers = effectiveItem?.clusterMembers ?? [];
  const highlights = (effectiveItem?.highlights ?? []).map(formatCardHighlightText);
  const localesLabel = effectiveItem
    ? formatStoreLocalesLabel(effectiveItem.availableLocales, uiLocale)
    : "";

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle={Platform.OS === "ios" ? "pageSheet" : "fullScreen"}
      onRequestClose={onClose}
    >
      <SafeAreaProvider style={{ flex: 1 }}>
        <View className="flex-1 bg-screen">
          <SafeAreaView
            edges={Platform.OS === "ios" ? ["bottom"] : ["top", "bottom"]}
            style={{ flex: 1 }}
          >
            {/* Header */}
            <View className="flex-row items-center justify-between border-b border-border-subtle px-4 py-3">
              <View className="min-w-0 flex-1 pr-2">
                <Text
                  textRole="headline"
                  numberOfLines={1}
                  className="font-t3-bold text-foreground"
                >
                  {(chatDetails ? null : effectiveItem?.name) ?? t("App Details", "应用详情")}
                </Text>
                {effectiveItem ? (
                  <Text textRole="micro" numberOfLines={1} className="text-foreground-muted">
                    {chatDetails ? null : `v${effectiveItem.version} · `}
                    {effectiveItem.authorName} · {localesLabel}
                  </Text>
                ) : null}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Close", "关闭")}
                hitSlop={10}
                onPress={onClose}
                className="size-8 items-center justify-center rounded-full bg-subtle active:opacity-75"
              >
                <SymbolView name="xmark" size={14} tintColorClassName="accent-icon" />
              </Pressable>
            </View>

            {!effectiveItem ? (
              (chatDetails?.fallback ?? null)
            ) : (
              <>
                <ScrollView
                  className="flex-1"
                  showsVerticalScrollIndicator={false}
                  contentContainerClassName="gap-4 pb-8"
                >
                  {/* Visual Poster Banner */}
                  {posterUrl ? (
                    <View className="relative aspect-[5/2] w-full overflow-hidden bg-subtle">
                      <Image
                        source={{ uri: posterUrl }}
                        contentFit="cover"
                        style={{ width: "100%", height: "100%" }}
                        onError={() => setPosterFailed(true)}
                      />
                      <View className="absolute top-3 left-3 flex-row items-center gap-1.5">
                        <View className="rounded-md bg-black/70 px-2 py-0.5">
                          <Text textRole="micro" className="font-t3-semibold text-white">
                            {publisherType === "official"
                              ? t("Official", "官方出品")
                              : t("Certified Dev", "认证开发者")}
                          </Text>
                        </View>
                        {isProtected ? (
                          <View className="rounded-md bg-black/70 px-2 py-0.5">
                            <Text textRole="micro" className="font-t3-medium text-amber-300">
                              {t("Verified", "正版认证")}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                    </View>
                  ) : null}

                  <View className="gap-4 px-4 pt-2">
                    {/* Hero Card */}
                    <View className="flex-row items-center gap-3.5">
                      {isCluster && clusterMembers.length > 0 ? (
                        <View className="flex-row items-center">
                          {clusterMembers.slice(0, 3).map((member, idx) => (
                            <View
                              key={member.templateId}
                              style={idx > 0 ? { marginLeft: -10 } : undefined}
                              className="rounded-2xl border-2 border-screen"
                            >
                              <BotvisMobileBotAvatar
                                avatar={member.avatar}
                                botId={member.templateId}
                                size={42}
                              />
                            </View>
                          ))}
                        </View>
                      ) : (
                        <BotvisMobileBotAvatar
                          avatar={effectiveItem.avatar}
                          botId={effectiveItem.id}
                          size={56}
                          storeApp
                        />
                      )}
                      <View className="min-w-0 flex-1 gap-1">
                        <Text textRole="headline" className="font-t3-bold text-foreground">
                          {effectiveItem.name}
                        </Text>
                        <Text textRole="caption" className="text-foreground-muted">
                          {isCluster
                            ? t(
                                `Multi-Role Suite · ${clusterMembers.length} Roles`,
                                `多角色套件 · ${clusterMembers.length} 角色`,
                              )
                            : effectiveItem.customRoleLabel}
                        </Text>
                        <View className="flex-row flex-wrap items-center gap-1.5 pt-0.5">
                          <View className="rounded-md bg-primary/12 px-2 py-0.5">
                            <Text textRole="micro" className="font-t3-medium text-primary-text">
                              {publisherType === "official"
                                ? t("Official", "官方出品")
                                : t("Certified Dev", "认证开发者")}
                            </Text>
                          </View>
                          {!chatDetails ? (
                            <View className="rounded-md bg-subtle px-2 py-0.5">
                              <Text textRole="micro" className="tabular-nums text-foreground-muted">
                                v{effectiveItem.version}
                              </Text>
                            </View>
                          ) : null}
                          <View className="rounded-md bg-subtle px-2 py-0.5">
                            <Text textRole="micro" className="tabular-nums text-foreground-muted">
                              {t(
                                effectiveItem.installCount === 1
                                  ? "1 install"
                                  : `${effectiveItem.installCount} installs`,
                                `${effectiveItem.installCount} 次安装`,
                              )}
                            </Text>
                          </View>
                        </View>
                      </View>
                    </View>

                    {chatDetails ? (
                      <View className="gap-2.5 border-y border-border-subtle py-3">
                        <View className="flex-row flex-wrap items-center justify-between gap-2">
                          <Text textRole="footnote" className="tabular-nums text-foreground">
                            {chatDetails.summary.versionLabel} {chatDetails.summary.version}
                          </Text>
                          <Pressable
                            accessibilityRole="button"
                            hitSlop={8}
                            onPress={() => setActiveTab("security")}
                            className="flex-row items-center gap-1 active:opacity-70"
                          >
                            <Text
                              textRole="footnote"
                              className="font-t3-medium tabular-nums text-primary-text"
                            >
                              {chatDetails.summary.status}
                            </Text>
                            <SymbolView
                              name="chevron.right"
                              size={12}
                              tintColorClassName="accent-icon"
                            />
                          </Pressable>
                        </View>
                        {hasUpdate && onTriggerUpdate ? (
                          <Button
                            size="compact"
                            label={
                              updating
                                ? t("Updating...", "更新中...")
                                : effectiveItem?.version
                                  ? t(
                                      `Update to v${effectiveItem.version}`,
                                      `更新至 v${effectiveItem.version}`,
                                    )
                                  : t("Update", "立即更新")
                            }
                            disabled={updating}
                            onPress={() => {
                              void onTriggerUpdate();
                            }}
                          />
                        ) : null}
                      </View>
                    ) : null}

                    {!chatDetails && (summaryText || overviewText) ? (
                      <StoreOverviewContent text={summaryText || overviewText} muted />
                    ) : null}

                    {/* Segmented Section Tabs */}
                    <View className="flex-row rounded-xl bg-subtle p-1">
                      {(
                        [
                          { id: "overview", label: t("Overview", "概览") },
                          { id: "capabilities", label: t("Capabilities", "能力与环境") },
                          { id: "security", label: t("Security & Log", "安全与版本") },
                        ] as const
                      ).map((tabItem) => {
                        const active = activeTab === tabItem.id;
                        return (
                          <Pressable
                            key={tabItem.id}
                            accessibilityRole="tab"
                            accessibilityState={{ selected: active }}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              setActiveTab(tabItem.id);
                            }}
                            className={cn(
                              "min-h-[34px] flex-1 items-center justify-center rounded-lg px-2",
                              active && "bg-card shadow-xs",
                            )}
                          >
                            <Text
                              textRole="caption"
                              className={cn(
                                active
                                  ? "font-t3-semibold text-foreground"
                                  : "text-foreground-muted",
                              )}
                            >
                              {tabItem.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>

                    {installError ? (
                      <View className="gap-2 rounded-2xl border border-red-500/35 bg-red-500/10 p-3.5">
                        <Text textRole="footnote" className="text-red-500">
                          {installError}
                        </Text>
                        {!installErrorIsAuth &&
                        effectiveItem.storeListingId &&
                        onReportInstallError ? (
                          <Button
                            size="compact"
                            tone="secondary"
                            label={t("Report to Developer", "上报给开发者")}
                            onPress={() => onReportInstallError(effectiveItem.storeListingId)}
                          />
                        ) : null}
                      </View>
                    ) : null}

                    {/* TAB 1: Overview */}
                    {activeTab === "overview" ? (
                      <View className="gap-3.5">
                        {chatDetails && (overviewText || summaryText) ? (
                          <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5">
                            <Text textRole="caption" className="font-t3-semibold text-foreground">
                              {t("About This App", "应用介绍")}
                            </Text>
                            <StoreOverviewContent text={overviewText || summaryText} />
                          </View>
                        ) : !chatDetails && hasDistinctOverview ? (
                          <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5">
                            <Text textRole="caption" className="font-t3-semibold text-foreground">
                              {t("About This App", "应用介绍")}
                            </Text>
                            <StoreOverviewContent text={overviewText} />
                          </View>
                        ) : null}
                        {/* Highlights */}
                        {highlights.length > 0 ? (
                          <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5">
                            <Text textRole="caption" className="font-t3-semibold text-foreground">
                              {t("Key Highlights", "核心亮点")}
                            </Text>
                            {highlights.map((hl) => (
                              <View key={hl} className="flex-row items-start gap-2">
                                <SymbolView
                                  name="checkmark.circle.fill"
                                  size={15}
                                  tintColorClassName="accent-adaptive-emerald-600-400"
                                  style={{ marginTop: 2 }}
                                />
                                <Text
                                  textRole="footnote"
                                  className="min-w-0 flex-1 text-foreground"
                                >
                                  {hl}
                                </Text>
                              </View>
                            ))}
                          </View>
                        ) : null}

                        {/* Multi-Role Members */}
                        {isCluster && clusterMembers.length > 0 ? (
                          <View className="gap-2.5 rounded-2xl border border-border-subtle bg-card p-3.5">
                            <Text textRole="caption" className="font-t3-semibold text-foreground">
                              {t(
                                `Included Roles (${clusterMembers.length})`,
                                `包含协作角色（${clusterMembers.length}）`,
                              )}
                            </Text>
                            {clusterMembers.map((member) => (
                              <View
                                key={member.templateId}
                                className="flex-row items-start gap-2.5 rounded-xl bg-screen p-2.5"
                              >
                                <BotvisMobileBotAvatar
                                  avatar={member.avatar}
                                  botId={member.templateId}
                                  size={34}
                                />
                                <View className="min-w-0 flex-1 gap-0.5">
                                  <Text
                                    textRole="footnote"
                                    className="font-t3-semibold text-foreground"
                                  >
                                    {member.name}
                                  </Text>
                                  <Text textRole="micro" className="text-primary-text">
                                    {member.roleLabel}
                                  </Text>
                                  {member.responsibility ? (
                                    <Text
                                      textRole="caption"
                                      numberOfLines={2}
                                      className="text-foreground-muted"
                                    >
                                      {member.responsibility}
                                    </Text>
                                  ) : null}
                                </View>
                              </View>
                            ))}
                          </View>
                        ) : null}

                        {/* Starter Prompts */}
                        {effectiveItem.starterPrompts && effectiveItem.starterPrompts.length > 0 ? (
                          <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5">
                            <Text textRole="caption" className="font-t3-semibold text-foreground">
                              {t("Starter Prompts", "开箱即用示例指令")}
                            </Text>
                            {effectiveItem.starterPrompts.slice(0, 4).map((sp) => (
                              <View
                                key={sp.prompt}
                                className="rounded-xl border border-border-subtle bg-screen px-3 py-2"
                              >
                                <Text textRole="caption" className="text-foreground">
                                  {sp.prompt}
                                </Text>
                              </View>
                            ))}
                          </View>
                        ) : null}

                        {/* Live Host Preflight Summary */}
                        {!chatDetails ? (
                          <View className="gap-2.5 rounded-2xl border border-border-subtle bg-card p-3.5">
                            <View className="flex-row items-center justify-between">
                              <Text textRole="caption" className="font-t3-semibold text-foreground">
                                {t("Pre-Install Check", "安装前环境检测")}
                              </Text>
                              {checkingPreflight ? (
                                <AppActivityIndicator />
                              ) : preflight ? (
                                <View
                                  className={cn(
                                    "rounded-full px-2 py-0.5",
                                    preflight.canInstall ? "bg-emerald-500/15" : "bg-amber-500/15",
                                  )}
                                >
                                  <Text
                                    textRole="micro"
                                    className={cn(
                                      "font-t3-semibold",
                                      preflight.canInstall
                                        ? "text-adaptive-emerald-700-300"
                                        : "text-adaptive-amber-700-300",
                                    )}
                                  >
                                    {preflight.canInstall
                                      ? t("Ready", "可安装")
                                      : t("Needs Attention", "需注意")}
                                  </Text>
                                </View>
                              ) : null}
                            </View>

                            {preflightError ? (
                              <Text textRole="caption" className="text-adaptive-amber-700-300">
                                {t(
                                  `Environment check unavailable: ${preflightError}`,
                                  `环境检测暂不可用：${preflightError}`,
                                )}
                              </Text>
                            ) : preflight ? (
                              <View className="gap-1.5">
                                <Text textRole="caption" className="text-foreground-muted">
                                  {t("Host OS: ", "主机系统：")}
                                  {OS_LABELS[preflight.currentOs] ?? preflight.currentOs} ·{" "}
                                  {t("Recommended: ", "推荐模型档位：")}
                                  {TIER_LABELS[preflight.recommendedModelTier]
                                    ? t(
                                        TIER_LABELS[preflight.recommendedModelTier]!.en,
                                        TIER_LABELS[preflight.recommendedModelTier]!.zh,
                                      )
                                    : preflight.recommendedModelTier}
                                </Text>
                                {!preflight.osCompatible ? (
                                  <View className="gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-2.5">
                                    <Text
                                      textRole="caption"
                                      className="text-adaptive-amber-700-300"
                                    >
                                      {preflight.osWarning ||
                                        t(
                                          "This app targets a different host OS.",
                                          "当前主机操作系统不在该应用官方支持列表中。",
                                        )}
                                    </Text>
                                    <View className="flex-row items-center justify-between gap-2">
                                      <Text textRole="caption" className="flex-1 text-foreground">
                                        {t("Install anyway on this host", "仍强制安装到当前主机")}
                                      </Text>
                                      <Switch
                                        value={allowIncompatibleOs}
                                        onValueChange={setAllowIncompatibleOs}
                                      />
                                    </View>
                                  </View>
                                ) : null}
                                {preflight.modelTierWarning ? (
                                  <Text textRole="caption" className="text-adaptive-amber-700-300">
                                    {preflight.modelTierWarning}
                                  </Text>
                                ) : null}
                              </View>
                            ) : (
                              <Text textRole="caption" className="text-foreground-muted">
                                {t("Checking host environment...", "正在检测主机运行环境...")}
                              </Text>
                            )}

                            {/* Permissions Acknowledgment */}
                            <View className="flex-row items-center justify-between gap-3 border-t border-border-subtle pt-2.5">
                              <View className="min-w-0 flex-1">
                                <Text textRole="caption" className="font-t3-medium text-foreground">
                                  {t("Confirm installation permissions", "确认安装权限")}
                                </Text>
                                <Text textRole="micro" className="text-foreground-muted">
                                  {t(
                                    "Schedules and external triggers start paused until you turn them on. Verified official apps follow your system default permissions; other apps ask for approval, and read-only data protections stay active.",
                                    "定时任务和外部触发安装后默认关闭，需你手动开启。官方认证应用会遵循你的系统默认权限设置，其他应用关键操作需你确认，受限数据的只读保护依然有效。",
                                  )}
                                </Text>
                              </View>
                              <Switch
                                value={permissionsAccepted}
                                onValueChange={setPermissionsAccepted}
                              />
                            </View>

                            {/* Optional Anonymous Telemetry */}
                            <View className="flex-row items-center justify-between gap-3 border-t border-border-subtle pt-2.5">
                              <View className="min-w-0 flex-1">
                                <Text textRole="caption" className="font-t3-medium text-foreground">
                                  {t("Anonymous Reliability Metrics", "匿名稳定性统计（可选）")}
                                </Text>
                                <Text textRole="micro" className="text-foreground-muted">
                                  {t(
                                    "Helps developers improve install & runtime reliability.",
                                    "仅上报匿名安装与运行成功率，不含任何对话内容。",
                                  )}
                                </Text>
                              </View>
                              <Switch
                                value={enableAppTelemetry}
                                onValueChange={setEnableAppTelemetry}
                              />
                            </View>
                          </View>
                        ) : null}
                      </View>
                    ) : null}

                    {/* TAB 2: Capabilities & Automation */}
                    {activeTab === "capabilities" ? (
                      <View className="gap-3.5">
                        {/* Capability Slots with Interactive Binding Picker */}
                        <View className="gap-2.5 rounded-2xl border border-border-subtle bg-card p-3.5">
                          <View className="flex-row items-center justify-between gap-2">
                            <Text textRole="caption" className="font-t3-semibold text-foreground">
                              {t("Required Tools & Services", "所需工具与服务")}
                            </Text>
                            {onOpenConnectors ? (
                              <Pressable
                                accessibilityRole="button"
                                onPress={() => {
                                  void Haptics.selectionAsync();
                                  onClose();
                                  onOpenConnectors();
                                }}
                                className="flex-row items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 active:opacity-75"
                              >
                                <SymbolView
                                  name="cable.connector"
                                  size={12}
                                  tintColorClassName="accent-primary-text"
                                />
                                <Text textRole="micro" className="font-t3-medium text-primary-text">
                                  {t("Connectors & MCP", "管理连接器")}
                                </Text>
                              </Pressable>
                            ) : null}
                          </View>
                          {preflight && preflight.capabilitySlots.length > 0 ? (
                            preflight.capabilitySlots.map((slot) => {
                              const defaultBinding = defaultSlotBindings[slot.slotKey];
                              const binding = effectiveSlotBindings[slot.slotKey];
                              const ready =
                                binding?.mode === "reused_local"
                                  ? true
                                  : binding?.mode === "official_gateway"
                                    ? slot.slotKey === "model.standard" || accountConnected
                                    : false;
                              const compatibleCandidates = slot.candidates.filter(
                                (c) => c.compatibility !== "cross_domain",
                              );
                              const hasGatewayCandidate = compatibleCandidates.some(
                                (c) => c.source === "gateway",
                              );
                              const showSyntheticGateway =
                                !hasGatewayCandidate &&
                                isStoreOfficialGatewaySlotKey(
                                  slot.slotKey,
                                  slot.preferredCapabilityCode,
                                );
                              const hasExactCandidate = compatibleCandidates.some(
                                (c) => c.compatibility !== "same_domain",
                              );
                              const canDefer = !slot.required || !hasExactCandidate;
                              const optionCount =
                                compatibleCandidates.length +
                                (showSyntheticGateway ? 1 : 0) +
                                (canDefer ? 1 : 0);
                              const canSwitchBinding = optionCount > 1;
                              const isEditing = canSwitchBinding && editingSlotKey === slot.slotKey;
                              const isOverridden = Boolean(
                                binding &&
                                defaultBinding &&
                                (binding.mode !== defaultBinding.mode ||
                                  binding.targetId !== defaultBinding.targetId),
                              );
                              const summary = describeStoreSlotBindingSummary(
                                slot,
                                binding,
                                uiLocale,
                              );
                              return (
                                <View
                                  key={slot.slotKey}
                                  className="gap-2 rounded-xl border border-border-subtle bg-screen p-2.5"
                                >
                                  <View className="flex-row items-center justify-between gap-2">
                                    <Text
                                      textRole="footnote"
                                      className="flex-1 font-t3-medium text-foreground"
                                    >
                                      {slot.label || slot.slotKey}
                                    </Text>
                                    <View
                                      className={cn(
                                        "rounded-full px-2 py-0.5",
                                        ready ? "bg-emerald-500/15" : "bg-amber-500/15",
                                      )}
                                    >
                                      <Text
                                        textRole="micro"
                                        className={cn(
                                          "font-t3-medium",
                                          ready
                                            ? "text-adaptive-emerald-700-300"
                                            : "text-adaptive-amber-700-300",
                                        )}
                                      >
                                        {ready
                                          ? t("Ready", "已满足")
                                          : binding?.mode === "official_gateway" &&
                                              !accountConnected
                                            ? t("Sign In / Setup", "待登录 / 配置")
                                            : slot.required
                                              ? t("Configure Later", "需配置")
                                              : t("Optional", "可选")}
                                      </Text>
                                    </View>
                                  </View>
                                  {slot.description ? (
                                    <Text textRole="micro" className="text-foreground-muted">
                                      {slot.description}
                                    </Text>
                                  ) : null}

                                  <View className="flex-row items-center justify-between gap-2 rounded-lg border border-border-subtle/70 bg-card px-2.5 py-2">
                                    <View className="min-w-0 flex-1 gap-0.5">
                                      <View className="flex-row items-center gap-1.5">
                                        <View className="rounded bg-primary/10 px-1.5 py-0.5">
                                          <Text
                                            textRole="micro"
                                            className="font-t3-medium text-primary-text"
                                          >
                                            {summary.sourceTag}
                                          </Text>
                                        </View>
                                        {isOverridden ? (
                                          <Text
                                            textRole="micro"
                                            className="font-t3-medium text-primary-text"
                                          >
                                            {t("Customized", "已调整")}
                                          </Text>
                                        ) : null}
                                      </View>
                                      <Text
                                        textRole="caption"
                                        numberOfLines={1}
                                        className="text-foreground"
                                      >
                                        {summary.primaryLabel}
                                      </Text>
                                    </View>
                                    {canSwitchBinding ? (
                                      <Pressable
                                        accessibilityRole="button"
                                        onPress={() => {
                                          void Haptics.selectionAsync();
                                          setEditingSlotKey((prev) =>
                                            prev === slot.slotKey ? null : slot.slotKey,
                                          );
                                        }}
                                        className="rounded-lg border border-border-subtle bg-screen px-2.5 py-1 active:opacity-75"
                                      >
                                        <Text
                                          textRole="micro"
                                          className="font-t3-medium text-foreground-muted"
                                        >
                                          {isEditing ? t("Done", "收起") : t("Change", "更改")}
                                        </Text>
                                      </Pressable>
                                    ) : null}
                                  </View>

                                  {isEditing ? (
                                    <View className="flex-row flex-wrap gap-1.5 pt-0.5">
                                      {showSyntheticGateway ? (
                                        <Pressable
                                          accessibilityRole="button"
                                          accessibilityState={{
                                            selected: binding?.mode === "official_gateway",
                                          }}
                                          onPress={() => {
                                            void Haptics.selectionAsync();
                                            setSlotBindings((prev) => ({
                                              ...prev,
                                              [slot.slotKey]: {
                                                slotKey: slot.slotKey,
                                                mode: "official_gateway",
                                                targetSource: "gateway",
                                                targetId: `gateway:${slot.slotKey}`,
                                                targetLabel:
                                                  slot.slotKey === "model.standard"
                                                    ? t(
                                                        "Local Default Agent Model",
                                                        "本机默认智能体模型",
                                                      )
                                                    : t(
                                                        "Botvis Official Connector",
                                                        "Botvis 官方连接器",
                                                      ),
                                              },
                                            }));
                                            setEditingSlotKey(null);
                                          }}
                                          className={cn(
                                            "rounded-full border px-2.5 py-1 active:opacity-75",
                                            binding?.mode === "official_gateway"
                                              ? "border-primary bg-primary/15"
                                              : "border-border-subtle bg-card",
                                          )}
                                        >
                                          <Text
                                            textRole="micro"
                                            className={cn(
                                              binding?.mode === "official_gateway"
                                                ? "font-t3-semibold text-primary-text"
                                                : "text-foreground-muted",
                                            )}
                                          >
                                            {t(
                                              "Official · Botvis Official Connector",
                                              "官方 · Botvis 官方连接器",
                                            )}
                                          </Text>
                                        </Pressable>
                                      ) : null}
                                      {compatibleCandidates.map((cand) => {
                                        const selected =
                                          binding?.targetId === cand.id &&
                                          binding?.mode !== "deferred_lazy";
                                        const candLabel =
                                          cand.source === "gateway"
                                            ? t(`Official · ${cand.label}`, `官方 · ${cand.label}`)
                                            : cand.source === "mcp" &&
                                                cand.compatibility === "same_domain"
                                              ? t(
                                                  `Compatible tool · ${cand.label}`,
                                                  `同类工具 · ${cand.label}`,
                                                )
                                              : t(`Local · ${cand.label}`, `本机 · ${cand.label}`);
                                        return (
                                          <Pressable
                                            key={cand.id}
                                            accessibilityRole="button"
                                            accessibilityState={{ selected }}
                                            onPress={() => {
                                              void Haptics.selectionAsync();
                                              setSlotBindings((prev) => ({
                                                ...prev,
                                                [slot.slotKey]: {
                                                  slotKey: slot.slotKey,
                                                  mode:
                                                    cand.source === "gateway"
                                                      ? "official_gateway"
                                                      : "reused_local",
                                                  targetSource: cand.source,
                                                  targetId: cand.id,
                                                  targetLabel: cand.label,
                                                  ...(cand.domain
                                                    ? { targetDomain: cand.domain }
                                                    : {}),
                                                  ...(cand.toolNames && cand.toolNames.length > 0
                                                    ? { targetToolNames: cand.toolNames }
                                                    : {}),
                                                },
                                              }));
                                              setEditingSlotKey(null);
                                            }}
                                            className={cn(
                                              "rounded-full border px-2.5 py-1 active:opacity-75",
                                              selected
                                                ? "border-primary bg-primary/15"
                                                : "border-border-subtle bg-card",
                                            )}
                                          >
                                            <Text
                                              textRole="micro"
                                              className={cn(
                                                selected
                                                  ? "font-t3-semibold text-primary-text"
                                                  : "text-foreground-muted",
                                              )}
                                            >
                                              {candLabel}
                                            </Text>
                                          </Pressable>
                                        );
                                      })}
                                      {canDefer ? (
                                        <Pressable
                                          accessibilityRole="button"
                                          accessibilityState={{
                                            selected: binding?.mode === "deferred_lazy",
                                          }}
                                          onPress={() => {
                                            void Haptics.selectionAsync();
                                            setSlotBindings((prev) => ({
                                              ...prev,
                                              [slot.slotKey]: {
                                                slotKey: slot.slotKey,
                                                mode: "deferred_lazy",
                                              },
                                            }));
                                            setEditingSlotKey(null);
                                          }}
                                          className={cn(
                                            "rounded-full border px-2.5 py-1 active:opacity-75",
                                            binding?.mode === "deferred_lazy"
                                              ? "border-primary bg-primary/15"
                                              : "border-border-subtle bg-card",
                                          )}
                                        >
                                          <Text
                                            textRole="micro"
                                            className={cn(
                                              binding?.mode === "deferred_lazy"
                                                ? "font-t3-semibold text-primary-text"
                                                : "text-foreground-muted",
                                            )}
                                          >
                                            {t("Bind Later", "安装后补绑")}
                                          </Text>
                                        </Pressable>
                                      ) : null}
                                      {isOverridden && defaultBinding ? (
                                        <Pressable
                                          accessibilityRole="button"
                                          onPress={() => {
                                            void Haptics.selectionAsync();
                                            setSlotBindings((prev) => ({
                                              ...prev,
                                              [slot.slotKey]: defaultBinding,
                                            }));
                                            setEditingSlotKey(null);
                                          }}
                                          className="rounded-full border border-border-subtle bg-card px-2.5 py-1 active:opacity-75"
                                        >
                                          <Text textRole="micro" className="text-foreground-muted">
                                            {t("Reset default", "恢复默认")}
                                          </Text>
                                        </Pressable>
                                      ) : null}
                                    </View>
                                  ) : null}
                                </View>
                              );
                            })
                          ) : chatDetails && effectiveItem.capabilityDetails?.length ? (
                            effectiveItem.capabilityDetails.map((capability) => (
                              <View
                                key={capability.slotKey}
                                className="gap-1 border-t border-border-subtle pt-2.5"
                              >
                                <Text
                                  textRole="footnote"
                                  className="font-t3-medium text-foreground"
                                >
                                  {capability.label}
                                </Text>
                                {capability.description ? (
                                  <Text textRole="caption" className="text-foreground-muted">
                                    {capability.description}
                                  </Text>
                                ) : null}
                              </View>
                            ))
                          ) : (effectiveItem.linkedCapabilities?.length ?? 0) > 0 ? (
                            <View className="flex-row flex-wrap gap-1.5">
                              {(effectiveItem.linkedCapabilities ?? []).map((cap) => {
                                const meta = BOT_STORE_CAPABILITY_META[cap];
                                return (
                                  <View
                                    key={cap}
                                    className="rounded-full border border-border-subtle bg-screen px-2.5 py-1"
                                  >
                                    <Text textRole="caption" className="text-foreground">
                                      {meta ? t(meta.en, meta.zh) : cap}
                                    </Text>
                                  </View>
                                );
                              })}
                            </View>
                          ) : (
                            <Text textRole="caption" className="text-foreground-muted">
                              {t(
                                "No extra external connectors required.",
                                "无需额外外部连接器，默认模型即可运行。",
                              )}
                            </Text>
                          )}
                        </View>

                        {/* Dependencies with One-Click Host Install */}
                        {preflight && preflight.dependencies.items.length > 0 ? (
                          <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5">
                            <Text textRole="caption" className="font-t3-semibold text-foreground">
                              {t("Host Dependencies", "主机运行依赖")}
                            </Text>
                            {depInstallNotice ? (
                              <Text textRole="micro" className="text-primary-text">
                                {depInstallNotice}
                              </Text>
                            ) : null}
                            {preflight.dependencies.items.map((dep) => (
                              <View
                                key={dep.id}
                                className="flex-row items-center justify-between gap-2 rounded-xl bg-screen px-3 py-2"
                              >
                                <View className="min-w-0 flex-1">
                                  <Text
                                    textRole="footnote"
                                    className="font-t3-medium text-foreground"
                                  >
                                    {dep.name}
                                  </Text>
                                  {dep.version || dep.installHint ? (
                                    <Text textRole="micro" className="text-foreground-muted">
                                      {dep.version ? `v${dep.version}` : dep.installHint}
                                    </Text>
                                  ) : null}
                                </View>
                                {dep.installed ? (
                                  <Text
                                    textRole="micro"
                                    className="font-t3-semibold text-adaptive-emerald-700-300"
                                  >
                                    {t("Installed", "已安装")}
                                  </Text>
                                ) : (
                                  <Pressable
                                    accessibilityRole="button"
                                    disabled={installingDepId !== null}
                                    onPress={() => void handleInstallDependency(dep.id)}
                                    className="rounded-full bg-primary/15 px-2.5 py-1 active:opacity-75"
                                  >
                                    <Text
                                      textRole="micro"
                                      className="font-t3-semibold text-primary-text"
                                    >
                                      {installingDepId === dep.id
                                        ? t("Installing...", "安装中...")
                                        : t("Install on Host", "主机安装")}
                                    </Text>
                                  </Pressable>
                                )}
                              </View>
                            ))}
                          </View>
                        ) : null}

                        {/* Skills, Schedules, Embedded Systems, Data Models */}
                        {detailMeta &&
                        (detailMeta.skills.length > 0 ||
                          detailMeta.schedules.length > 0 ||
                          detailMeta.embeddedSystems.length > 0 ||
                          detailMeta.dataModels.length > 0) ? (
                          <View className="gap-2.5 rounded-2xl border border-border-subtle bg-card p-3.5">
                            <View className="flex-row items-center justify-between gap-2">
                              <Text textRole="caption" className="font-t3-semibold text-foreground">
                                {t("Bundled Components", "内置组件清单")}
                              </Text>
                              {detailMeta.dataModels.length > 0 && onOpenDataHub ? (
                                <Pressable
                                  accessibilityRole="button"
                                  onPress={() => {
                                    void Haptics.selectionAsync();
                                    onClose();
                                    onOpenDataHub();
                                  }}
                                  className="flex-row items-center gap-1 rounded-full border border-border-subtle bg-screen px-2.5 py-1 active:opacity-75"
                                >
                                  <SymbolView
                                    name="internaldrive"
                                    size={11}
                                    tintColorClassName="accent-icon"
                                  />
                                  <Text textRole="micro" className="font-t3-medium text-foreground">
                                    {t("Open Data Hub", "查看数据中心")}
                                  </Text>
                                </Pressable>
                              ) : null}
                            </View>
                            {detailMeta.skills.length > 0 ? (
                              <Text textRole="caption" className="text-foreground-muted">
                                {t(
                                  `Skills (${detailMeta.skills.length}): `,
                                  `内置技能（${detailMeta.skills.length}）：`,
                                )}
                                {detailMeta.skills.map((s) => s.name).join(", ")}
                              </Text>
                            ) : null}
                            {detailMeta.schedules.length > 0 ? (
                              <Text textRole="caption" className="text-foreground-muted">
                                {t(
                                  `Schedules (${detailMeta.schedules.length}, paused on install): `,
                                  `定时任务（${detailMeta.schedules.length}，默认暂停）：`,
                                )}
                                {detailMeta.schedules
                                  .map((s) => `${s.name} (${s.cron})`)
                                  .join(", ")}
                              </Text>
                            ) : null}
                            {detailMeta.embeddedSystems.length > 0 ? (
                              <Text textRole="caption" className="text-foreground-muted">
                                {t(
                                  `Embedded Systems (${detailMeta.embeddedSystems.length}): `,
                                  `内置托管系统（${detailMeta.embeddedSystems.length}）：`,
                                )}
                                {detailMeta.embeddedSystems.map((s) => s.name).join(", ")}
                              </Text>
                            ) : null}
                            {detailMeta.dataModels.length > 0 ? (
                              <Text textRole="caption" className="text-foreground-muted">
                                {t(
                                  `Data Tables (${detailMeta.dataModels.length}): `,
                                  `本地数据模型（${detailMeta.dataModels.length}）：`,
                                )}
                                {detailMeta.dataModels.map((m) => m.displayName).join(", ")}
                              </Text>
                            ) : null}
                          </View>
                        ) : null}
                      </View>
                    ) : null}

                    {/* TAB 3: Security & Versions */}
                    {activeTab === "security" ? (
                      <View className="gap-3.5">
                        {detailMeta ? (
                          <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5">
                            <Text textRole="caption" className="font-t3-semibold text-foreground">
                              {t("Security & Compatibility", "安全与兼容性")}
                            </Text>
                            <Text textRole="caption" className="text-foreground-muted">
                              {t("Supported OS: ", "支持系统：")}
                              {detailMeta.os.map((o) => OS_LABELS[o] ?? o).join(" / ")}
                            </Text>
                            <Text textRole="caption" className="text-foreground-muted">
                              {t("Security Audit: ", "安全审查：")}
                              {detailMeta.securityAudit.badge} · {t("Risk: ", "风险等级：")}
                              {detailMeta.securityAudit.riskLevel}
                            </Text>
                            {detailMeta.securityAudit.summary ? (
                              <Text textRole="caption" className="text-foreground">
                                {detailMeta.securityAudit.summary}
                              </Text>
                            ) : null}
                            {isProtected ? (
                              <Text textRole="micro" className="text-foreground-muted">
                                {t(
                                  "Verified app: built-in workflows are maintained and protected by the developer out of the box. You can still personalize behavior anytime with preferences and memory.",
                                  "正版安全应用：核心能力由开发者维护并安全保护，安装即用；你依然可以随时通过个性化设置和记忆按习惯微调。",
                                )}
                              </Text>
                            ) : null}
                          </View>
                        ) : null}

                        <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-3.5">
                          <Text textRole="caption" className="font-t3-semibold text-foreground">
                            {t("Version History", "版本更新记录")}
                          </Text>
                          {versions.length === 0 ? (
                            <Text textRole="caption" className="text-foreground-muted">
                              v{effectiveItem.version} · {formatShortDate(effectiveItem.updatedAt)}
                            </Text>
                          ) : (
                            versions.map((ver) => (
                              <View
                                key={ver.id}
                                className="gap-1 border-b border-border-subtle pb-2 last:border-b-0 last:pb-0"
                              >
                                <View className="flex-row items-center justify-between">
                                  <Text
                                    textRole="footnote"
                                    className="font-t3-semibold text-foreground"
                                  >
                                    v{ver.version}
                                  </Text>
                                  <Text textRole="micro" className="text-foreground-muted">
                                    {formatShortDate(ver.createdAt)}
                                  </Text>
                                </View>
                                {ver.changelog ? (
                                  <Text textRole="caption" className="text-foreground-muted">
                                    {ver.changelog}
                                  </Text>
                                ) : null}
                              </View>
                            ))
                          )}
                        </View>
                      </View>
                    ) : null}
                  </View>
                </ScrollView>

                {/* Sticky Bottom CTA Bar */}
                {!chatDetails ? (
                  <View className="gap-2.5 border-t border-border-subtle bg-screen px-4 py-3">
                    {installedBotId && !hasUpdate ? (
                      <Button
                        fullWidth
                        tone="primary"
                        label={t("Open App", "打开应用")}
                        icon="bubble.left"
                        onPress={() => {
                          onClose();
                          onOpenInstalledBot?.(installedBotId);
                        }}
                      />
                    ) : requiresLoginToInstall ? (
                      <>
                        <View className="gap-1 rounded-xl border border-primary/25 bg-primary/[0.06] px-3 py-2.5">
                          <Text textRole="caption" className="font-t3-semibold text-foreground">
                            {t("Botvis Account Sign-In Required", "下载安装需先登录 Botvis 账号")}
                          </Text>
                          <Text textRole="micro" className="leading-relaxed text-foreground-muted">
                            {accountCheckHint ??
                              t(
                                "Sign in on your connected desktop/web host (Settings → Account), then tap below to refresh.",
                                "请先在已连接的桌面端或网页端（设置 → 账号）登录 Botvis 账号，完成后点击下方按钮刷新。",
                              )}
                          </Text>
                        </View>
                        <Button
                          fullWidth
                          tone="primary"
                          loading={checkingAccount}
                          disabled={!onRefreshAccountStatus}
                          label={
                            checkingAccount
                              ? t("Checking Sign-In Status...", "正在检测登录状态...")
                              : t("I've Signed In · Refresh Status", "已完成登录 · 刷新状态")
                          }
                          icon="arrow.clockwise"
                          onPress={() => void handleRefreshAccount()}
                        />
                      </>
                    ) : hasUpdate && onTriggerUpdate ? (
                      <Button
                        fullWidth
                        tone="primary"
                        loading={updating}
                        label={
                          updating
                            ? t("Updating...", "正在更新...")
                            : t(
                                `Update to v${effectiveItem.version}`,
                                `更新至 v${effectiveItem.version}`,
                              )
                        }
                        icon="arrow.up.circle"
                        onPress={() => {
                          onClose();
                          onTriggerUpdate();
                        }}
                      />
                    ) : (
                      <Button
                        fullWidth
                        tone="primary"
                        loading={installing}
                        disabled={!canInstallNow}
                        label={
                          installing
                            ? t("Installing...", "正在安装...")
                            : checkingPreflight
                              ? t("Checking...", "检测环境中...")
                              : t("Get & Install", "一键获取并安装")
                        }
                        icon="tray.and.arrow.down"
                        onPress={() => void handleConfirmInstall()}
                      />
                    )}
                  </View>
                ) : null}
              </>
            )}
          </SafeAreaView>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}
