import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseStoreOverviewBlocks, type storeAppSummary } from "@t3tools/client-runtime/bot-store";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpCircleIcon,
  BookOpenIcon,
  BoxesIcon,
  CheckCircle2Icon,
  ClockIcon,
  Code2Icon,
  CpuIcon,
  DatabaseIcon,
  DownloadIcon,
  ExternalLinkIcon,
  GlobeIcon,
  HistoryIcon,
  LayoutGridIcon,
  LockIcon,
  LogInIcon,
  PlayCircleIcon,
  PlugIcon,
  PlusIcon,
  RefreshCwIcon,
  ServerIcon,
  Settings2Icon,
  ShieldCheckIcon,
  TerminalIcon,
  WebhookIcon,
  WrenchIcon,
} from "lucide-react";
import type {
  BotPackCapabilitySlotBinding,
  BotPackPreflightReport,
  BotTemplate,
  BotTemplateDependencyCheckResult,
  BotTemplateDependencyInstallResult,
  BotvisAccountState,
  BotvisCapabilityConfigMap,
  CloudBotStoreListing,
  CloudBotStoreVersion,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";

import { DataModelPicker, type DataApproval } from "./DataModelPicker.tsx";
import { BotvisBotAvatar } from "../components/BotvisBotAvatar.tsx";
import { openBotvisWelcomeOnboarding, useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import {
  cloudListingToBotTemplate,
  extractCloudListingDetailMeta,
  formatStoreLocalesLabel,
} from "./botStoreCatalog.logic.ts";
import {
  type BotStoreDeployOptions,
  buildDefaultSlotBindings,
  buildSlotBindingOptions,
  canConfirmBotPackInstall,
  describeStoreSlotBindingSummary,
  mergeCapabilityTableRows,
  requiresBotvisAccountLoginForStoreInstall,
  resolveSelectedSlotOptionValue,
  summarizeSlotReadiness,
} from "./botStoreInstall.logic.ts";
import {
  resolveTemplateProtectionMode,
  resolveTemplatePublisherType,
} from "./botStoreRoles.logic.ts";

export type BotStoreDetailTabId =
  | "overview"
  | "capabilities"
  | "systems"
  | "automation"
  | "security"
  | "versions";

const CAPABILITY_META: Readonly<
  Record<string, { readonly en: string; readonly zh: string; readonly descZh: string }>
> = {
  "image.generate": {
    en: "Image Gen",
    zh: "官方生图",
    descZh: "商品主图、场景图、详情首屏视觉生成（支持官方连接器或本机连接器）",
  },
  "video.generate": {
    en: "Video Gen",
    zh: "官方生视频",
    descZh: "商品图转带货短视频、质感展示镜头生成（支持官方连接器或本机连接器）",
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

const DETAIL_OS_LABELS: Readonly<Record<string, string>> = {
  darwin: "macOS",
  win32: "Windows",
  linux: "Linux",
};

const DETAIL_TIER_LABELS: Readonly<Record<string, { readonly en: string; readonly zh: string }>> = {
  reasoning: { en: "Reasoning Tier", zh: "推理档模型 (Reasoning)" },
  coding: { en: "Coding Tier", zh: "编程档模型 (Coding)" },
  fast: { en: "Fast Tier", zh: "极速档模型 (Fast)" },
};

function formatDuration(sec?: number): string {
  if (!sec || sec <= 0) return "01:00";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function parseTimeLabelToSec(timeLabel?: string): number | null {
  if (!timeLabel) return null;
  const parts = timeLabel
    .trim()
    .split(":")
    .map((part) => Number.parseInt(part, 10));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0]! * 60 + parts[1]!;
  if (parts.length === 3) return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
  return null;
}

function createInstallAttemptId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `install-${Date.now()}`;
}

function formatIsoDateShort(iso?: string | null): string {
  if (!iso) return "-";
  const trimmed = iso.trim();
  return trimmed.length >= 10 ? trimmed.slice(0, 10) : trimmed;
}

interface StoreDetailProps {
  readonly template: BotTemplate;
  readonly cloudListing?: CloudBotStoreListing | null | undefined;
  readonly existingBotByName: ReadonlyMap<string, string>;
  readonly installedBotId?: string | null | undefined;
  readonly installedVersion?: string | null | undefined;
  readonly hasUpdate?: boolean | undefined;
  readonly updating?: boolean | undefined;
  readonly updateNotice?: string | null | undefined;
  readonly updateError?: string | null | undefined;
  readonly accountState: BotvisAccountState | null;
  readonly accountLoaded?: boolean | undefined;
  readonly capabilityConfigs: BotvisCapabilityConfigMap | null;
  readonly installingId: string | null;
  readonly autoInstallRequested?: boolean | undefined;
  readonly onAutoInstallHandled?: (() => void) | undefined;
  readonly onBack: () => void;
  readonly onDeploy: (tpl: BotTemplate, options: BotStoreDeployOptions) => Promise<void>;
  readonly onUpdate?: (() => Promise<void> | void) | undefined;
  readonly onOpenBot: (botId: string) => void;
  readonly onOpenGatewaySettings: () => void;
}

export type BotStoreDetailPageViewProps =
  | (StoreDetailProps & { readonly chatDetails?: never })
  | (Pick<StoreDetailProps, "template" | "cloudListing"> &
      Partial<StoreDetailProps> & {
        readonly chatDetails: {
          readonly summary: ReturnType<typeof storeAppSummary>;
          readonly versions: readonly CloudBotStoreVersion[];
        };
      });

export function BotStoreDetailPageView({
  chatDetails,
  template,
  cloudListing = null,
  existingBotByName = new Map<string, string>(),
  installedBotId = null,
  installedVersion = null,
  hasUpdate = false,
  updating = false,
  updateNotice = null,
  updateError = null,
  accountState = null,
  accountLoaded = true,
  capabilityConfigs = null,
  installingId = null,
  autoInstallRequested = false,
  onAutoInstallHandled,
  onBack,
  onDeploy,
  onUpdate,
  onOpenBot,
  onOpenGatewaySettings,
}: BotStoreDetailPageViewProps) {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const locale = useBotvisLocale();
  const t = useBotvisText();

  const [activeTab, setActiveTab] = useState<BotStoreDetailTabId>("overview");
  const [activeChapterIdx, setActiveChapterIdx] = useState(0);
  const [posterFailed, setPosterFailed] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const tabsRef = useRef<HTMLElement>(null);
  const demoVideoRef = useRef<HTMLVideoElement | null>(null);
  const [depCheck, setDepCheck] = useState<BotTemplateDependencyCheckResult | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets external scroll container DOM to top on mount
  useEffect(() => {
    if (chatDetails) return;
    const el = rootRef.current;
    if (!el) return;
    let parent: HTMLElement | null = el.parentElement;
    while (parent) {
      if (parent.scrollTop > 0) {
        parent.scrollTop = 0;
      }
      parent = parent.parentElement;
    }
    el.scrollIntoView({ block: "start" });
  }, [chatDetails]);
  const [preflight, setPreflight] = useState<BotPackPreflightReport | null>(null);
  const [detailListing, setDetailListing] = useState<CloudBotStoreListing | null>(cloudListing);
  const [versions, setVersions] = useState<readonly CloudBotStoreVersion[]>(
    chatDetails?.versions ?? [],
  );
  const [loadingVersions, setLoadingVersions] = useState(
    Boolean(
      !chatDetails &&
      template.source === "cloud" &&
      template.storeSlug &&
      typeof api.getCloudBotStoreListing === "function",
    ),
  );
  const [dataApproval, setDataApproval] = useState<DataApproval | null>(null);
  const [permissionsAccepted, setPermissionsAccepted] = useState(true);
  const [allowIncompatibleOs, setAllowIncompatibleOs] = useState(false);
  const [connectorGapsAcknowledged, setConnectorGapsAcknowledged] = useState(false);
  const [enableAppTelemetry, setEnableAppTelemetry] = useState(false);
  const [slotBindings, setSlotBindings] = useState<Record<string, BotPackCapabilitySlotBinding>>(
    {},
  );
  const [editingSlotKey, setEditingSlotKey] = useState<string | null>(null);
  const [checkingDeps, setCheckingDeps] = useState(!chatDetails);
  const [installingDepId, setInstallingDepId] = useState<string | null>(null);
  const [installingAllDeps, setInstallingAllDeps] = useState(false);
  const [depInstallLogs, setDepInstallLogs] = useState<
    Record<string, BotTemplateDependencyInstallResult>
  >({});

  const installLocale: "zh" | "en" = locale === "zh" ? "zh" : "en";
  const effectiveTemplate = useMemo(
    () =>
      !chatDetails && detailListing
        ? cloudListingToBotTemplate(detailListing, installLocale)
        : template,
    [chatDetails, detailListing, installLocale, template],
  );
  const detailMeta = useMemo(
    () => extractCloudListingDetailMeta(detailListing ?? cloudListing),
    [cloudListing, detailListing],
  );

  const title = effectiveTemplate.name;
  const roleLabel = effectiveTemplate.customRoleLabel;
  const description = effectiveTemplate.description;
  const isCluster = effectiveTemplate.kind === "cluster";
  const publisherType = resolveTemplatePublisherType(effectiveTemplate);
  const permissionLabel =
    effectiveTemplate.source === "cloud" && publisherType === "official"
      ? t("Uses system permissions", "跟随系统权限")
      : t("Approval required", "需审批确认");
  const isStoreProtected = resolveTemplateProtectionMode(effectiveTemplate) === "store_protected";
  const localesLabel = formatStoreLocalesLabel(effectiveTemplate.availableLocales, installLocale);
  const chapters = effectiveTemplate.demoVideo?.chapters ?? [];
  const activeChapter = chapters[activeChapterIdx] ?? chapters[0] ?? null;

  const runDependencyCheck = useCallback(async () => {
    setCheckingDeps(true);
    try {
      if (typeof api.preflightBotPack === "function") {
        const pf = await api.preflightBotPack(
          template.source === "cloud" && template.storeSlug
            ? { cloudSlug: template.storeSlug }
            : { templateId: template.id },
        );
        setPreflight(pf);
        setDepCheck(pf.dependencies);
        setSlotBindings((prev) => ({
          ...buildDefaultSlotBindings(pf.capabilitySlots, installLocale),
          ...prev,
        }));
      } else {
        const result = await api.checkBotTemplateDependencies(template.id);
        setDepCheck(result);
      }
    } catch {
      try {
        const result = await api.checkBotTemplateDependencies(template.id);
        setDepCheck(result);
      } catch {
        setDepCheck(null);
      }
    } finally {
      setCheckingDeps(false);
    }
  }, [api, installLocale, template.id, template.source, template.storeSlug]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads live preflight diagnostics and version history when viewing a store pack
  useEffect(() => {
    if (chatDetails) return;
    let cancelled = false;
    const load = async () => {
      try {
        if (typeof api.preflightBotPack === "function") {
          const pf = await api.preflightBotPack(
            template.source === "cloud" && template.storeSlug
              ? { cloudSlug: template.storeSlug }
              : { templateId: template.id },
          );
          if (!cancelled) {
            setPreflight(pf);
            setDepCheck(pf.dependencies);
            setSlotBindings(buildDefaultSlotBindings(pf.capabilitySlots, installLocale));
            setEditingSlotKey(null);
          }
          return;
        }
      } catch {
        // Fallback to checkBotTemplateDependencies
      }
      try {
        const result = await api.checkBotTemplateDependencies(template.id);
        if (!cancelled) setDepCheck(result);
      } catch {
        if (!cancelled) setDepCheck(null);
      }
    };
    void load().finally(() => {
      if (!cancelled) setCheckingDeps(false);
    });
    if (
      template.source === "cloud" &&
      template.storeSlug &&
      typeof api.getCloudBotStoreListing === "function"
    ) {
      void api
        .getCloudBotStoreListing(template.storeSlug)
        .then((res) => {
          if (cancelled) return;
          setDetailListing(res.listing);
          setVersions(res.versions ?? []);
        })
        .catch(() => {
          // Keep catalog snapshot if detail endpoint is unavailable
        })
        .finally(() => {
          if (!cancelled) setLoadingVersions(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [api, chatDetails, installLocale, template.id, template.source, template.storeSlug]);

  const accountConnected = accountState?.connected === true;
  const prevAccountConnectedRef = useRef(accountConnected);
  const autoInstallAuthPromptedRef = useRef(false);
  const autoInstallTriggeredRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-runs live host preflight once the user finishes signing in on this detail page
  useEffect(() => {
    const wasConnected = prevAccountConnectedRef.current;
    prevAccountConnectedRef.current = accountConnected;
    if (!wasConnected && accountConnected) {
      autoInstallAuthPromptedRef.current = false;
      void runDependencyCheck();
    }
  }, [accountConnected, runDependencyCheck]);

  const handleInstallSingleDep = async (dependencyId: string) => {
    setInstallingDepId(dependencyId);
    try {
      const res = await api.installBotTemplateDependency(template.id, dependencyId);
      setDepInstallLogs((prev) => ({ ...prev, [dependencyId]: res }));
      await runDependencyCheck();
    } finally {
      setInstallingDepId(null);
    }
  };

  const missingInstallableDeps = (depCheck?.items ?? []).filter(
    (item) => item.status !== "installed" && item.installable,
  );

  const handleInstallAllMissing = async () => {
    if (missingInstallableDeps.length === 0) return;
    setInstallingAllDeps(true);
    try {
      for (const item of missingInstallableDeps) {
        setInstallingDepId(item.dependencyId);
        const res = await api.installBotTemplateDependency(template.id, item.dependencyId);
        setDepInstallLogs((prev) => ({ ...prev, [item.dependencyId]: res }));
      }
      await runDependencyCheck();
    } finally {
      setInstallingDepId(null);
      setInstallingAllDeps(false);
    }
  };

  const defaultSlotBindings = useMemo(
    () => buildDefaultSlotBindings(preflight?.capabilitySlots ?? [], installLocale),
    [installLocale, preflight?.capabilitySlots],
  );

  const slotReadiness = useMemo(
    () =>
      summarizeSlotReadiness({
        capabilitySlots: preflight?.capabilitySlots,
        fallbackSlotKeys: effectiveTemplate.linkedCapabilities,
        slotBindings,
        accountState,
        capabilityConfigs,
        locale: installLocale,
      }),
    [
      accountState,
      capabilityConfigs,
      effectiveTemplate.linkedCapabilities,
      installLocale,
      preflight?.capabilitySlots,
      slotBindings,
    ],
  );

  const resolveCapabilityStatus = (
    slotKey: string,
    code: string,
  ): {
    readonly ready: boolean;
    readonly label: string;
    readonly detail?: string | undefined;
  } => {
    const probed = slotReadiness.bySlotKey[slotKey] ?? slotReadiness.bySlotKey[code];
    if (probed) {
      if (probed.ready) {
        return {
          ready: true,
          label:
            probed.reasonCode === "ready_byok"
              ? t("Ready · Custom", "已满足 · 自定义")
              : probed.reasonCode === "ready_gateway"
                ? t("Ready · Official", "已满足 · 官方")
                : t("Ready · Local", "已满足 · 本机"),
          detail: probed.reasonText,
        };
      }
      return {
        ready: false,
        label:
          probed.reasonCode === "deferred_lazy"
            ? t("Gap · Deferred", "缺口 · 延迟绑定")
            : probed.reasonCode === "mcp_offline"
              ? t("Gap · MCP Offline", "缺口 · MCP 离线")
              : probed.reasonCode === "not_logged_in"
                ? t("Sign In / Setup", "待登录 / 配置")
                : t("Gap · Needs Setup", "缺口 · 待配置"),
        detail: probed.reasonText,
      };
    }
    const slotConfig = capabilityConfigs?.slots?.[code as keyof BotvisCapabilityConfigMap["slots"]];
    if (slotConfig?.mode === "byok" && slotConfig.byok?.apiKeySecretRef) {
      return { ready: true, label: t("Ready · Custom Connector", "已满足 · 自定义连接器") };
    }
    if (code === "model.standard") {
      return { ready: true, label: t("Ready · Agent Model", "已满足 · 默认模型") };
    }
    if (accountState?.connected) {
      return { ready: true, label: t("Ready · Official Connector", "已满足 · 官方连接器") };
    }
    return { ready: false, label: t("Gap · Needs Connector Setup", "缺口 · 待配置连接器") };
  };

  const clusterMembers = effectiveTemplate.clusterMembers ?? [];
  const installedCount = isCluster
    ? clusterMembers.filter((member) => existingBotByName.has(member.name.trim().toLowerCase()))
        .length
    : existingBotByName.has(title.trim().toLowerCase())
      ? 1
      : 0;
  const singleInstalledBotId =
    installedBotId ??
    (!isCluster ? (existingBotByName.get(title.trim().toLowerCase()) ?? null) : null);

  const capabilityRows =
    effectiveTemplate.capabilityDetails && effectiveTemplate.capabilityDetails.length > 0
      ? effectiveTemplate.capabilityDetails
      : (effectiveTemplate.linkedCapabilities ?? []).map((code) => ({
          code,
          slotKey: code,
          label: CAPABILITY_META[code]
            ? t(CAPABILITY_META[code]!.en, CAPABILITY_META[code]!.zh)
            : code,
          description: CAPABILITY_META[code]?.descZh ?? "",
          required: true,
        }));

  const mergedCapabilityRows = useMemo(
    () => mergeCapabilityTableRows(capabilityRows, preflight?.capabilitySlots),
    [capabilityRows, preflight?.capabilitySlots],
  );

  const connectorsCount = detailMeta?.connectors.length ?? 0;
  const capabilitiesAndMcpCount = Math.max(
    slotReadiness.totalCount,
    mergedCapabilityRows.length + connectorsCount,
  );
  const dataModelCount = Math.max(
    preflight?.manifest.dataModels?.length ?? 0,
    detailMeta?.dataModels.length ?? 0,
  );
  const systemsAndInterfacesCount =
    (detailMeta?.embeddedSystems.length ?? 0) +
    dataModelCount +
    (detailMeta?.webhooks.length ?? 0) +
    (detailMeta?.exposedApis.length ?? 0);
  const automationAndAssetsCount =
    (detailMeta?.schedules.length ?? 0) +
    (detailMeta?.skills.length ?? 0) +
    (detailMeta?.quickCommands.length ?? 0) +
    (detailMeta?.knowledgeSeeds.length ?? 0);
  const hasSecurityAlert = Boolean(
    (preflight && !preflight.osCompatible && !allowIncompatibleOs) ||
    (depCheck && !depCheck.allRequiredSatisfied) ||
    (preflight && !permissionsAccepted),
  );
  const hasConnectorGaps = !checkingDeps && slotReadiness.gapCount > 0;

  const tabs: ReadonlyArray<{
    readonly id: BotStoreDetailTabId;
    readonly en: string;
    readonly zh: string;
    readonly count?: number | undefined;
    readonly badgeText?: string | undefined;
    readonly badgeTone?: "default" | "warning" | "success" | undefined;
    readonly alert?: boolean | undefined;
  }> = [
    { id: "overview", en: "Overview & Preview", zh: "概览与预览" },
    {
      id: "capabilities",
      en: "Capabilities",
      zh: "所需能力",
      count: slotReadiness.totalCount > 0 ? undefined : capabilitiesAndMcpCount,
      badgeText:
        slotReadiness.totalCount > 0
          ? hasConnectorGaps
            ? t(
                `${slotReadiness.gapCount} Gap / ${slotReadiness.totalCount}`,
                `缺口 ${slotReadiness.gapCount}/${slotReadiness.totalCount}`,
              )
            : checkingDeps
              ? `${slotReadiness.totalCount}`
              : t(`${slotReadiness.totalCount} Ready`, `${slotReadiness.totalCount} 已就绪`)
          : undefined,
      badgeTone:
        slotReadiness.totalCount > 0
          ? hasConnectorGaps
            ? "warning"
            : checkingDeps
              ? "default"
              : "success"
          : "default",
      alert: hasConnectorGaps,
    },
    {
      id: "systems",
      en: "Workspace & Data",
      zh: "内置工作台与表",
      count: systemsAndInterfacesCount,
    },
    {
      id: "automation",
      en: "Automation & Skills",
      zh: "自动化与技能",
      count: automationAndAssetsCount,
    },
    {
      id: "security",
      en: "Privacy & Setup",
      zh: "安全与环境",
      alert: hasSecurityAlert,
    },
    {
      id: "versions",
      en: "Version History",
      zh: "版本历史",
      count: versions.length > 0 ? versions.length : 1,
    },
  ];

  const requiresLoginToInstall = requiresBotvisAccountLoginForStoreInstall({
    source: effectiveTemplate.source,
    storeSlug: effectiveTemplate.storeSlug,
    accountConnected,
  });

  const models = preflight?.manifest.dataModels;
  const installDisabled =
    Boolean(models?.length && dataApproval?.acceptedDataModels !== models) ||
    installingId !== null ||
    !canConfirmBotPackInstall({
      checkingDeps,
      preflight,
      permissionsAccepted,
      allowIncompatibleOs,
      requiresLogin: requiresLoginToInstall,
      connectorGapCount: slotReadiness.gapCount,
      connectorGapsAcknowledged,
    });

  // Auto-trigger download/install when woken from botvis.dev deep link (?autoInstall=1):
  // 1) If not logged in yet, open the Botvis sign-in modal right over this detail page and wait.
  // 2) Once logged in and preflight passes without requiring extra manual approvals, start install.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- executes external deep-link auto-install handoff after account & preflight hydrate
  useEffect(() => {
    if (chatDetails || !onDeploy || !autoInstallRequested || !accountLoaded) return;
    if (requiresLoginToInstall) {
      if (!autoInstallAuthPromptedRef.current) {
        autoInstallAuthPromptedRef.current = true;
        openBotvisWelcomeOnboarding();
      }
      return;
    }
    if (checkingDeps || installingId !== null || autoInstallTriggeredRef.current) return;
    if (singleInstalledBotId) {
      onAutoInstallHandled?.();
      return;
    }
    if (installDisabled) {
      onAutoInstallHandled?.();
      return;
    }
    autoInstallTriggeredRef.current = true;
    onAutoInstallHandled?.();
    void onDeploy(template, {
      ...dataApproval,
      acceptPermissions: permissionsAccepted,
      allowIncompatibleOs: Boolean(preflight && !preflight.osCompatible && allowIncompatibleOs),
      enableAppTelemetry,
      attemptId: createInstallAttemptId(),
      slotBindings: Object.keys(slotBindings).length > 0 ? slotBindings : undefined,
    });
  }, [
    accountLoaded,
    allowIncompatibleOs,
    autoInstallRequested,
    chatDetails,
    checkingDeps,
    dataApproval,
    enableAppTelemetry,
    installDisabled,
    installingId,
    onAutoInstallHandled,
    onDeploy,
    permissionsAccepted,
    preflight,
    requiresLoginToInstall,
    singleInstalledBotId,
    slotBindings,
    template,
  ]);

  return (
    <div
      ref={rootRef}
      data-bot-store-detail-page=""
      className="mx-auto flex w-full max-w-[1320px] flex-col gap-5 p-4 sm:p-6"
    >
      {!chatDetails ? (
        <>
          {/* Top Breadcrumb & Secondary Tools Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-xs">
              <Button size="xs" variant="outline" data-bot-store-back-btn="" onClick={onBack}>
                <ArrowLeftIcon className="size-3.5" />
                <span>{t("Back to AI App Store", "返回 AI 应用商店")}</span>
              </Button>
              <span className="text-muted-foreground">/</span>
              <span className="font-mono text-muted-foreground">
                {effectiveTemplate.storeSlug ?? effectiveTemplate.id}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="xs"
                variant="outline"
                disabled={checkingDeps || installingAllDeps}
                onClick={() => void runDependencyCheck()}
              >
                <RefreshCwIcon className={`size-3 ${checkingDeps ? "animate-spin" : ""}`} />
                <span>{t("Check Environment", "检测本机环境")}</span>
              </Button>
              <Button size="xs" variant="outline" onClick={onOpenGatewaySettings}>
                <Settings2Icon className="size-3" />
                <span>{t("Connectors", "连接器设置")}</span>
              </Button>
            </div>
          </div>

          {detailListing?.isOwner === true ? (
            <div
              data-bot-store-owner-banner=""
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-foreground"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Code2Icon className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>
                  {t(
                    "You are the developer of this app · Go to Developer Center to manage source code, launch a verification sandbox, or publish a new version.",
                    "你是该应用的开发者 · 前往开发者中心管理源码、启动验证环境或发布新版",
                  )}
                </span>
              </div>
              <Button
                size="xs"
                variant="outline"
                className="shrink-0 border-amber-500/40 bg-background/80"
                onClick={() => {
                  void navigate({
                    to: "/$",
                    params: { _splat: "developer-center" },
                    state: { developerListingId: detailListing.id },
                  });
                }}
              >
                <span>{t("Open Developer Center", "前往开发者中心")}</span>
                <ArrowRightIcon className="size-3.5" />
              </Button>
            </div>
          ) : null}

          {updateNotice ? (
            <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
              {updateNotice}
            </div>
          ) : null}

          {updateError ? (
            <div className="rounded-lg border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive-foreground">
              {updateError}
            </div>
          ) : null}

          {models?.length ? (
            <DataModelPicker
              key={JSON.stringify(models)}
              models={models}
              onChange={setDataApproval}
            />
          ) : null}
        </>
      ) : null}
      {/* Apple App Store–Style Hero Card */}
      <section className="space-y-5 workspace-card p-5 sm:p-6">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
          {/* Large App Store Squircle Icon */}
          <div className="w-fit shrink-0">
            {isCluster && clusterMembers.length > 0 ? (
              <div className="flex -space-x-2.5 pt-1">
                {clusterMembers.slice(0, 3).map((member) => (
                  <div key={member.templateId} className="rounded-2xl shadow-xs ring-2 ring-card">
                    <BotvisBotAvatar
                      avatar={member.avatar}
                      botId={member.templateId}
                      state="idle"
                      size={52}
                      decorative
                    />
                  </div>
                ))}
              </div>
            ) : (
              <div className="overflow-hidden rounded-[20px] shadow-sm ring-1 ring-border/70">
                <BotvisBotAvatar
                  avatar={effectiveTemplate.avatar}
                  botId={effectiveTemplate.id}
                  state="idle"
                  size={76}
                  decorative
                />
              </div>
            )}
          </div>

          <div className="min-w-0 flex-1 space-y-2.5">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                  {title}
                </h1>
                <Badge
                  data-publisher-badge={publisherType}
                  variant={publisherType === "official" ? "default" : "info"}
                  size="sm"
                >
                  {publisherType === "official"
                    ? t("👑 Official", "👑 官方出品")
                    : t("🟦 Certified Developer", "🟦 认证开发者")}
                </Badge>
                {isStoreProtected ? (
                  <Badge variant="warning" size="sm">
                    <LockIcon className="mr-1 size-3" />
                    {t("Protected", "闭源受保护")}
                  </Badge>
                ) : null}
                {hasUpdate ? (
                  <Badge variant="warning" size="sm" data-bot-store-detail-update-badge="">
                    <ArrowUpCircleIcon className="mr-1 size-3" />
                    {t(
                      `Update v${effectiveTemplate.version} Ready`,
                      `可更新 v${effectiveTemplate.version}`,
                    )}
                  </Badge>
                ) : installedCount > 0 || singleInstalledBotId ? (
                  <Badge variant="success" size="sm">
                    <CheckCircle2Icon className="mr-1 size-3" />
                    {isCluster && installedCount > 0
                      ? t(
                          `${installedCount}/${clusterMembers.length} Installed`,
                          `已安装 ${installedCount}/${clusterMembers.length}`,
                        )
                      : installedVersion
                        ? t(`Installed v${installedVersion}`, `已安装 v${installedVersion}`)
                        : t("Installed", "已安装")}
                  </Badge>
                ) : null}
              </div>
              <div className="text-sm font-medium text-muted-foreground">
                {isCluster
                  ? t(
                      `Multi-Role AI App Suite · ${clusterMembers.length} Roles`,
                      `多角色 AI 应用套件 · ${clusterMembers.length} 个协同角色`,
                    )
                  : roleLabel}
              </div>
              <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
                {description}
              </p>
            </div>

            {chatDetails ? (
              <div className="space-y-2 pt-1">
                <div className="flex flex-wrap items-center gap-3 text-sm tabular-nums">
                  <span>
                    {chatDetails.summary.versionLabel} {chatDetails.summary.version}
                  </span>
                  <button
                    type="button"
                    className="inline-flex cursor-pointer items-center gap-1 text-primary hover:underline"
                    onClick={() => {
                      setActiveTab("versions");
                      tabsRef.current?.scrollIntoView({ block: "start" });
                    }}
                  >
                    {chatDetails.summary.status} <ArrowRightIcon className="size-3.5" />
                  </button>
                  {hasUpdate && onUpdate ? (
                    <Button
                      type="button"
                      size="xs"
                      disabled={updating}
                      onClick={() => void onUpdate()}
                    >
                      <ArrowUpCircleIcon className="size-3.5" />
                      <span>
                        {updating
                          ? t("Updating...", "更新中...")
                          : t(
                              `Update to v${effectiveTemplate.version}`,
                              `更新至 v${effectiveTemplate.version}`,
                            )}
                      </span>
                    </Button>
                  ) : null}
                </div>
                {updateNotice ? (
                  <p className="text-xs text-emerald-700 dark:text-emerald-300">{updateNotice}</p>
                ) : null}
                {updateError ? <p className="text-xs text-destructive">{updateError}</p> : null}
              </div>
            ) : (
              <>
                {/* Primary Action Row */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {hasUpdate && onUpdate ? (
                    <>
                      {requiresLoginToInstall ? (
                        <Button
                          size="sm"
                          data-bot-store-login-to-update=""
                          onClick={() => openBotvisWelcomeOnboarding()}
                        >
                          <LogInIcon className="size-4" />
                          <span>
                            {t(
                              `Sign in to Update v${effectiveTemplate.version}`,
                              `登录后更新至 v${effectiveTemplate.version}`,
                            )}
                          </span>
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          data-bot-store-detail-update-btn=""
                          disabled={updating || installingId !== null}
                          onClick={() => void onUpdate()}
                        >
                          <ArrowUpCircleIcon className="size-4" />
                          <span>
                            {updating
                              ? t("Updating...", "更新中...")
                              : t(
                                  `Update to v${effectiveTemplate.version}`,
                                  `更新至 v${effectiveTemplate.version}`,
                                )}
                          </span>
                        </Button>
                      )}
                      {singleInstalledBotId ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            onOpenBot?.(singleInstalledBotId);
                          }}
                        >
                          <span>{t("Open App", "打开应用")}</span>
                        </Button>
                      ) : null}
                    </>
                  ) : (
                    <>
                      {singleInstalledBotId ? (
                        <Button
                          size="sm"
                          onClick={() => {
                            onOpenBot?.(singleInstalledBotId);
                          }}
                        >
                          <span>{t("Open App", "打开应用")}</span>
                        </Button>
                      ) : null}
                      {!requiresLoginToInstall && hasConnectorGaps && !connectorGapsAcknowledged ? (
                        <Button
                          size="sm"
                          variant="outline"
                          data-bot-store-review-gaps-btn=""
                          onClick={() => setActiveTab("capabilities")}
                        >
                          <AlertTriangleIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
                          <span>
                            {t(
                              `Review ${slotReadiness.gapCount} Capability Gap(s)`,
                              `先确认 ${slotReadiness.gapCount} 项能力缺口`,
                            )}
                          </span>
                        </Button>
                      ) : null}
                      {requiresLoginToInstall ? (
                        <Button
                          size="sm"
                          variant={singleInstalledBotId ? "outline" : "default"}
                          data-bot-store-login-to-install=""
                          onClick={() => openBotvisWelcomeOnboarding()}
                        >
                          <LogInIcon className="size-4" />
                          <span>
                            {isCluster
                              ? t("Sign in to Get Suite", "登录后获取套件")
                              : singleInstalledBotId
                                ? t("Sign in to Install Copy", "登录后再装一份")
                                : t("Sign in to Get", "登录后获取")}
                          </span>
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant={singleInstalledBotId ? "outline" : "default"}
                          data-bot-store-confirm-install=""
                          disabled={installDisabled}
                          onClick={() =>
                            void onDeploy?.(template, {
                              ...dataApproval,
                              acceptPermissions: permissionsAccepted,
                              allowIncompatibleOs: Boolean(
                                preflight && !preflight.osCompatible && allowIncompatibleOs,
                              ),
                              enableAppTelemetry,
                              attemptId: createInstallAttemptId(),
                              slotBindings:
                                Object.keys(slotBindings).length > 0 ? slotBindings : undefined,
                            })
                          }
                        >
                          <PlusIcon className="size-4" />
                          <span>
                            {installingId === template.id
                              ? t("Installing...", "获取中...")
                              : hasConnectorGaps && connectorGapsAcknowledged
                                ? t("Get Anyway", "知晓缺口并获取")
                                : isCluster
                                  ? t("Get Suite", "获取套件")
                                  : singleInstalledBotId
                                    ? t("Install Copy", "再装一份")
                                    : t("Get", "获取")}
                          </span>
                        </Button>
                      )}
                    </>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5 pl-1 text-[11px] text-muted-foreground">
                    {effectiveTemplate.version ? (
                      <Badge variant="outline" size="sm">
                        v{effectiveTemplate.version}
                      </Badge>
                    ) : null}
                    <Badge variant="outline" size="sm">
                      <GlobeIcon className="mr-1 size-3" />
                      {localesLabel}
                    </Badge>
                    <Badge variant="outline" size="sm">
                      {t("100% Local Data", "数据 100% 本地")}
                    </Badge>
                  </div>
                </div>
                {requiresLoginToInstall ? (
                  <div
                    data-bot-store-login-required-notice=""
                    className="flex flex-wrap items-center gap-2 rounded-xl border border-primary/25 bg-primary/[0.06] px-3 py-2 text-xs text-foreground"
                  >
                    <LockIcon className="size-3.5 shrink-0 text-primary" />
                    <span>
                      {t(
                        "Sign in to your Botvis account to download and install apps from the store.",
                        "下载安装应用商店中的应用需先登录 Botvis 账号，登录后即可一键获取。",
                      )}
                    </span>
                  </div>
                ) : null}
              </>
            )}
          </div>
        </div>

        {/* Horizontal Specs Strip */}
        <div
          data-bot-store-meta-strip=""
          className="grid grid-cols-2 divide-y divide-border/60 rounded-xl border border-border/80 bg-card sm:grid-cols-4 sm:divide-x sm:divide-y-0"
        >
          <div className="px-4 py-3 text-center">
            <div className="text-[11px] font-medium text-muted-foreground">
              {t("Developer", "开发者与获取量")}
            </div>
            <div className="mt-1 truncate text-sm font-semibold text-foreground">
              {effectiveTemplate.authorName || "Botvis Official"}
            </div>
            <div className="mt-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
              {effectiveTemplate.installCount ?? 0} {t("installs", "次获取")}
            </div>
          </div>

          <div className="px-4 py-3 text-center">
            <div className="text-[11px] font-medium text-muted-foreground">
              {t("Compatibility", "跨平台支持")}
            </div>
            <div className="mt-1.5 flex flex-wrap justify-center gap-1">
              {(detailMeta?.os ?? preflight?.supportedOs ?? ["darwin", "win32", "linux"]).map(
                (osCode) => (
                  <Badge key={osCode} variant="secondary" size="sm">
                    {DETAIL_OS_LABELS[osCode] ?? osCode}
                  </Badge>
                ),
              )}
            </div>
          </div>

          <div className="px-4 py-3 text-center">
            <div className="text-[11px] font-medium text-muted-foreground">
              {t("Recommended Model", "推荐模型档位")}
            </div>
            <div className="mt-1 text-sm font-semibold text-foreground">
              {(() => {
                const tierKey =
                  detailMeta?.recommendedModelTier ??
                  preflight?.recommendedModelTier ??
                  "reasoning";
                const meta = DETAIL_TIER_LABELS[tierKey] ?? DETAIL_TIER_LABELS.reasoning!;
                return t(meta.en, meta.zh);
              })()}
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
              {detailMeta?.recommendedModelTier ?? preflight?.recommendedModelTier ?? "reasoning"}
            </div>
          </div>

          <div className="px-4 py-3 text-center">
            <div className="text-[11px] font-medium text-muted-foreground">
              {t("Safety & Health", "安全评级与健康度")}
            </div>
            <div className="mt-1 text-sm font-semibold text-emerald-600 dark:text-emerald-400">
              {t(
                `Risk ${(detailMeta?.securityAudit.riskLevel ?? "low").toUpperCase()}`,
                `风险 ${(detailMeta?.securityAudit.riskLevel ?? "low").toUpperCase()}`,
              )}
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
              {detailMeta && detailMeta.telemetry.totalEvents > 0
                ? `${Math.round(detailMeta.telemetry.successRate * 100)}% ${t("healthy", "成功率")} (${detailMeta.telemetry.totalEvents})`
                : t("Verified Clean", "暂无异常上报")}
            </div>
          </div>
        </div>

        {/* Connector Readiness & Gap Callout */}
        {hasConnectorGaps ? (
          <div
            data-bot-store-connector-gap-callout=""
            className="space-y-2.5 rounded-xl border border-amber-500/40 bg-amber-500/8 px-4 py-3 text-xs text-amber-900 dark:text-amber-200"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangleIcon className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>
                  {t(
                    `Connector & Capability Gaps Detected: ${slotReadiness.gapCount} unmet out of ${slotReadiness.totalCount} (${slotReadiness.requiredGapCount} required, ${slotReadiness.optionalGapCount} optional)`,
                    `连接器与能力缺口检测：共需 ${slotReadiness.totalCount} 项，本机已满足 ${slotReadiness.readyCount} 项，当前缺口 ${slotReadiness.gapCount} 项（必选缺口 ${slotReadiness.requiredGapCount} / 可选缺口 ${slotReadiness.optionalGapCount}）`,
                  )}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button size="xs" variant="outline" onClick={() => setActiveTab("capabilities")}>
                  {t("Inspect & Bind Gaps", "查看与调整缺口")}
                </Button>
                <Button size="xs" variant="outline" onClick={onOpenGatewaySettings}>
                  {t("Open Connectors", "前往连接器设置")}
                </Button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {slotReadiness.gaps.map((gap) => (
                <span
                  key={gap.slotKey}
                  className="inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-background/80 px-2 py-0.5 text-[11px] text-foreground"
                >
                  <span className="font-medium">{gap.label}</span>
                  <span className="font-mono text-[10px] text-muted-foreground">
                    ({gap.slotKey})
                  </span>
                  <span className="text-[10px] text-amber-700 dark:text-amber-300">
                    · {gap.required ? t("Required", "必选") : t("Optional", "可选")}
                  </span>
                </span>
              ))}
            </div>
            <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-xs font-medium text-foreground">
              <input
                type="checkbox"
                data-acknowledge-connector-gaps-checkbox=""
                checked={connectorGapsAcknowledged}
                onChange={(e) => setConnectorGapsAcknowledged(e.target.checked)}
                className="size-3.5 rounded border-border accent-primary"
              />
              <span>
                {t(
                  `I acknowledge the ${slotReadiness.gapCount} connector gap(s) above and want to install first (Botvis will keep reminding me in Bot chat and intercept runtime errors until configured).`,
                  `我已知晓上述 ${slotReadiness.gapCount} 项连接器/能力缺口，仍选择先安装（安装后 Bot 对话页顶部会持续提醒，且下次运行时若触发缺失能力错误，框架会自动拦截并提示补齐配置）。`,
                )}
              </span>
            </label>
          </div>
        ) : null}

        {/* Readiness Status Callout when action is needed */}
        {hasSecurityAlert ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-800 dark:text-amber-300">
            <div className="flex items-center gap-2">
              <AlertTriangleIcon className="size-4 shrink-0" />
              <span>
                {preflight && !preflight.osCompatible && !allowIncompatibleOs
                  ? t(
                      "Current OS is not in the declared support list. Review Security & Deps to inspect or override.",
                      "当前系统不在声明支持列表中，请前往「安全权限与依赖」标签页核对或勾选强行安装。",
                    )
                  : !permissionsAccepted
                    ? t(
                        "Please review and confirm the permission declaration checklist before installing.",
                        "安装前请先前往「安全权限与依赖」标签页核对并确认权限声明清单。",
                      )
                    : t(
                        "Some required local dependencies are missing. You can install them in one click under Security & Deps.",
                        "存在未安装的必需本机依赖，可前往「安全权限与依赖」标签页在线一键安装。",
                      )}
              </span>
            </div>
            <Button size="xs" variant="outline" onClick={() => setActiveTab("security")}>
              {t("Inspect Security & Deps", "去核对与调整")}
            </Button>
          </div>
        ) : null}
      </section>

      {/* Fixed / Sticky Horizontal Tab Switcher */}
      <nav
        ref={tabsRef}
        aria-label={t("AI App detail sections", "AI 应用详情分页")}
        data-bot-store-detail-tabs=""
        className="sticky top-0 z-20 flex flex-wrap items-center gap-1.5 rounded-xl border border-border bg-card/95 p-1.5 shadow-xs backdrop-blur-md"
      >
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              data-detail-tab={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                isActive
                  ? "bg-primary text-primary-foreground shadow-xs"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              <span>{t(tab.en, tab.zh)}</span>
              {tab.badgeText ? (
                <span
                  data-detail-tab-badge={tab.id}
                  className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums ${
                    isActive
                      ? "bg-primary-foreground/20 text-primary-foreground"
                      : tab.badgeTone === "warning"
                        ? "bg-amber-500/18 text-amber-800 dark:text-amber-300"
                        : tab.badgeTone === "success"
                          ? "bg-emerald-500/18 text-emerald-700 dark:text-emerald-300"
                          : "bg-muted text-muted-foreground"
                  }`}
                >
                  {tab.badgeText}
                </span>
              ) : typeof tab.count === "number" ? (
                <span
                  className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums ${
                    isActive
                      ? "bg-primary-foreground/20 text-primary-foreground"
                      : "bg-muted text-muted-foreground"
                  }`}
                >
                  {tab.count}
                </span>
              ) : null}
              {tab.alert ? (
                <span
                  className="size-2 rounded-full bg-amber-500"
                  aria-label={t("Action required", "需要关注")}
                />
              ) : null}
            </button>
          );
        })}
      </nav>

      {/* Tab 1: Overview & Preview (App Store Hierarchy: Preview First -> What's Included -> Highlights) */}
      {activeTab === "overview" ? (
        <div className="space-y-5" data-detail-panel="overview">
          {/* 1. Preview Video & Interactive Chapter Jump Gallery (Front & Center like App Store) */}
          {effectiveTemplate.demoVideo ? (
            <section data-bot-store-demo-video="" className="overflow-hidden workspace-card">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/30 px-5 py-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <PlayCircleIcon className="size-4 text-primary" />
                  <span>
                    {effectiveTemplate.demoVideo.url
                      ? t("App Preview & Chapter Walkthrough", "实机演示预览与章节导航")
                      : t("App Preview", "应用效果预览")}
                  </span>
                </div>
                {effectiveTemplate.demoVideo.url ? (
                  <span className="rounded-md bg-background px-2 py-0.5 font-mono text-xs text-muted-foreground tabular-nums">
                    {formatDuration(effectiveTemplate.demoVideo.durationSec)}
                  </span>
                ) : (
                  <span className="rounded-md bg-background px-2 py-0.5 text-xs text-muted-foreground">
                    {effectiveTemplate.demoVideo.posterUrl
                      ? t("Cover Preview", "封面预览")
                      : t("Workflow Preview", "流程预览")}
                  </span>
                )}
              </div>

              <div className="space-y-4 p-5">
                {effectiveTemplate.demoVideo.url ? (
                  <video
                    ref={demoVideoRef}
                    controls
                    poster={effectiveTemplate.demoVideo.posterUrl ?? undefined}
                    src={effectiveTemplate.demoVideo.url}
                    className="aspect-video w-full max-w-4xl rounded-xl border border-border bg-black object-cover shadow-xs"
                  />
                ) : effectiveTemplate.demoVideo.posterUrl && !posterFailed ? (
                  <div className="relative overflow-hidden rounded-xl border border-border bg-muted/20">
                    <img
                      src={effectiveTemplate.demoVideo.posterUrl}
                      alt={effectiveTemplate.demoVideo.title ?? title}
                      onError={() => setPosterFailed(true)}
                      className="aspect-video w-full max-w-4xl object-cover"
                    />
                  </div>
                ) : (
                  <div className="relative flex aspect-[24/8] flex-col justify-between overflow-hidden rounded-xl border border-border/80 bg-muted/35 p-5">
                    <div className="flex items-center justify-between gap-2">
                      <Badge variant="default" size="sm">
                        {activeChapter?.timeLabel ?? t("Text Preview", "纯文本预览")}
                      </Badge>
                      {activeChapter?.capability && CAPABILITY_META[activeChapter.capability] ? (
                        <Badge variant="secondary" size="sm">
                          <CpuIcon className="mr-1 size-3" />
                          {t(
                            CAPABILITY_META[activeChapter.capability]!.en,
                            CAPABILITY_META[activeChapter.capability]!.zh,
                          )}
                        </Badge>
                      ) : activeChapter?.capability ? (
                        <Badge variant="secondary" size="sm">
                          {activeChapter.capability}
                        </Badge>
                      ) : (
                        <Badge variant="outline" size="sm">
                          {t("Preview", "流程预览")}
                        </Badge>
                      )}
                    </div>
                    <div className="my-auto space-y-1.5 py-2">
                      <div className="text-base font-semibold text-foreground">
                        {activeChapter?.title ?? effectiveTemplate.demoVideo.title ?? title}
                      </div>
                      <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground sm:text-sm">
                        {activeChapter?.description ??
                          effectiveTemplate.demoVideo.summary ??
                          description}
                      </p>
                    </div>
                    <div className="flex items-center justify-between border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
                      <span>
                        {effectiveTemplate.demoVideo.title ?? t("Workflow Preview", "实战流程预览")}
                      </span>
                      <span className="font-mono tabular-nums">
                        {chapters.length > 0
                          ? `${activeChapterIdx + 1}/${chapters.length}`
                          : t("Preview", "流程预览")}
                      </span>
                    </div>
                  </div>
                )}

                {chapters.length > 0 ? (
                  <div className="space-y-3">
                    {/* Quick Interactive Chapter Pills (click seeks video!) */}
                    {effectiveTemplate.demoVideo.url ? (
                      <div className="flex flex-wrap gap-1.5">
                        {chapters.map((chapter, idx) => {
                          const isSelected = idx === activeChapterIdx;
                          return (
                            <button
                              key={`pill-${chapter.timeLabel}-${chapter.title}`}
                              type="button"
                              onClick={() => {
                                setActiveChapterIdx(idx);
                                const sec = parseTimeLabelToSec(chapter.timeLabel);
                                if (sec !== null && demoVideoRef.current) {
                                  demoVideoRef.current.currentTime = sec;
                                  void demoVideoRef.current.play().catch(() => {});
                                }
                              }}
                              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                                isSelected
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-border bg-background text-foreground hover:border-primary/50 hover:bg-accent"
                              }`}
                            >
                              <span className="font-mono text-[11px] opacity-85">
                                {chapter.timeLabel}
                              </span>
                              <span className="font-medium">{chapter.title}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : null}

                    <div className="overflow-x-auto rounded-xl border border-border/80 bg-background/60">
                      <table
                        data-bot-store-demo-table=""
                        className="w-full border-collapse text-left text-xs"
                      >
                        <thead>
                          <tr className="border-b border-border/70 bg-muted/40 text-[11px] font-medium text-muted-foreground">
                            <th className="px-4 py-2.5 whitespace-nowrap">{t("Time", "时间点")}</th>
                            <th className="px-4 py-2.5 whitespace-nowrap">
                              {t("Chapter", "演示节点")}
                            </th>
                            <th className="px-4 py-2.5">{t("Details", "说明")}</th>
                            <th className="px-4 py-2.5 whitespace-nowrap">
                              {t("Capability", "关联能力")}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/60">
                          {chapters.map((chapter, idx) => {
                            const capMeta = chapter.capability
                              ? CAPABILITY_META[chapter.capability]
                              : undefined;
                            const isSelected = idx === activeChapterIdx;
                            return (
                              <tr
                                key={`${chapter.timeLabel}-${chapter.title}`}
                                onClick={() => {
                                  setActiveChapterIdx(idx);
                                  const sec = parseTimeLabelToSec(chapter.timeLabel);
                                  if (sec !== null && demoVideoRef.current) {
                                    demoVideoRef.current.currentTime = sec;
                                    void demoVideoRef.current.play().catch(() => {});
                                  }
                                }}
                                className={`cursor-pointer transition-colors ${
                                  isSelected ? "bg-primary/8" : "hover:bg-muted/35"
                                }`}
                              >
                                <td className="px-4 py-3 align-top font-mono text-xs text-primary tabular-nums whitespace-nowrap">
                                  {chapter.timeLabel}
                                </td>
                                <td className="px-4 py-3 align-top font-medium text-foreground whitespace-nowrap">
                                  {chapter.title}
                                </td>
                                <td className="px-4 py-3 align-top text-xs leading-relaxed text-muted-foreground">
                                  {chapter.description || "-"}
                                </td>
                                <td className="px-4 py-3 align-top whitespace-nowrap">
                                  {chapter.capability ? (
                                    <Badge variant="outline" size="sm">
                                      {capMeta
                                        ? `${t(capMeta.en, capMeta.zh)} (${chapter.capability})`
                                        : chapter.capability}
                                    </Badge>
                                  ) : (
                                    <span className="text-muted-foreground">-</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}

          {/* 2. App Store "What's Included Out of the Box" 4-Tile Strip */}
          <section className="space-y-3 workspace-card p-5">
            <div className="text-sm font-semibold text-foreground">
              {t("Included Out of the Box", "安装即自带能力")}
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <button
                type="button"
                onClick={() => setActiveTab("systems")}
                className="flex cursor-pointer items-start gap-3 rounded-xl border border-border/80 bg-background/70 p-3.5 text-left transition-colors hover:border-primary/45"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <LayoutGridIcon className="size-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-foreground">
                    {t("Built-in Workspace", "专属交互工作台")}
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    {(detailMeta?.embeddedSystems.length ?? 0) > 0
                      ? t(
                          `${detailMeta!.embeddedSystems.length} embedded UI app(s)`,
                          `${detailMeta!.embeddedSystems.length} 个内置可视化子系统`,
                        )
                      : t("AI Chat Workspace", "AI 专属对话工作台")}
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("systems")}
                className="flex cursor-pointer items-start gap-3 rounded-xl border border-border/80 bg-background/70 p-3.5 text-left transition-colors hover:border-primary/45"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/12 text-sky-600 dark:text-sky-400">
                  <DatabaseIcon className="size-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-foreground">
                    {t("Local Data Hub", "本地数据中心")}
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    {dataModelCount > 0
                      ? t(
                          `${dataModelCount} auto-created table(s)`,
                          `自动建 ${dataModelCount} 张业务数据表`,
                        )
                      : t("Local asset & memory storage", "本机资产与记忆存储")}
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("automation")}
                className="flex cursor-pointer items-start gap-3 rounded-xl border border-border/80 bg-background/70 p-3.5 text-left transition-colors hover:border-primary/45"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/12 text-amber-600 dark:text-amber-400">
                  <ClockIcon className="size-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-foreground">
                    {t("Automation & Skills", "定时任务与技能")}
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    {t(
                      `${detailMeta?.schedules.length ?? 0} schedule(s) · ${detailMeta?.skills.length ?? 0} skill(s)`,
                      `${detailMeta?.schedules.length ?? 0} 条定时 · ${detailMeta?.skills.length ?? 0} 项内置技能`,
                    )}
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("security")}
                className="flex cursor-pointer items-start gap-3 rounded-xl border border-border/80 bg-background/70 p-3.5 text-left transition-colors hover:border-primary/45"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
                  <ShieldCheckIcon className="size-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-foreground">
                    {t("Privacy & Control", "隐私与权限保护")}
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    {t("Local execution · Approval guard", "本机运行 · 关键操作需确认")}
                  </div>
                </div>
              </button>
            </div>
          </section>

          {/* 3. App Description, Highlights & Quick-Start Prompts */}
          <section className="space-y-4 workspace-card p-5">
            <div className="text-sm font-semibold text-foreground">
              {t("About This AI App", "应用介绍与核心亮点")}
            </div>
            {isStoreProtected ? (
              <div
                data-store-protected-notice=""
                className="flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/8 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300"
              >
                <LockIcon className="mt-0.5 size-4 shrink-0" />
                <span>
                  {t(
                    "Protected AI App: core blueprint is encrypted locally via AES-256-GCM (non-exportable). You can freely personalize habits via Local Override Rules and Memory.",
                    "受保护正版 AI 应用：安装后核心蓝图在本机 AES-256-GCM 加密保护；完整开放「本地追加规则」与「记忆层」供你按个人习惯微调。",
                  )}
                </span>
              </div>
            ) : null}
            {(() => {
              const overviewBlocks = parseStoreOverviewBlocks(
                effectiveTemplate.overview ?? description,
              );
              if (overviewBlocks.length === 0) return null;
              return (
                <div
                  data-bot-store-overview=""
                  className="space-y-2.5 text-sm leading-relaxed text-muted-foreground"
                >
                  {overviewBlocks.map((block) =>
                    block.kind === "bullet" ? (
                      <div key={block.key} className="flex items-start gap-2.5">
                        <span
                          aria-hidden="true"
                          className="mt-2 size-1.5 shrink-0 rounded-full bg-primary/75"
                        />
                        <p className="min-w-0 flex-1">{block.text}</p>
                      </div>
                    ) : (
                      <p key={block.key}>{block.text}</p>
                    ),
                  )}
                </div>
              );
            })()}
            {effectiveTemplate.highlights && effectiveTemplate.highlights.length > 0 ? (
              <ul className="grid gap-2.5 sm:grid-cols-2">
                {effectiveTemplate.highlights.map((item) => (
                  <li
                    key={item}
                    className="flex items-start gap-2 rounded-xl border border-border/70 bg-background/60 px-3.5 py-2.5 text-xs text-foreground/90"
                  >
                    <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-success" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {effectiveTemplate.starterPrompts && effectiveTemplate.starterPrompts.length > 0 ? (
              <div className="space-y-2 pt-2">
                <div className="text-xs font-medium text-muted-foreground">
                  {t("Try Asking After Install", "安装后可以直接这样说")}
                </div>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {effectiveTemplate.starterPrompts.map((sp) => (
                    <div
                      key={sp.prompt}
                      className="rounded-xl border border-border/70 bg-background/70 px-3.5 py-2.5 text-xs leading-relaxed text-foreground/90"
                    >
                      “{sp.prompt}”
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </section>

          {/* Bot Architecture & Cluster Topology */}
          {isCluster && clusterMembers.length > 0 ? (
            <section className="space-y-4 workspace-card p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <BoxesIcon className="size-4 text-primary" />
                  <span>{t("Cluster Topology & Bot Roles", "集群角色构成与协同接力链路")}</span>
                </div>
                <span className="text-xs text-muted-foreground">
                  {t(
                    "One-click deploy creates and links all member Bots automatically.",
                    "一键部署将自动创建全部子 Bot 并写入协同交接指令",
                  )}
                </span>
              </div>

              <div className="grid gap-3 md:grid-cols-3">
                {[...clusterMembers]
                  .sort((a, b) => a.order - b.order)
                  .map((member, idx, arr) => {
                    const memberInstalledId =
                      existingBotByName.get(member.name.trim().toLowerCase()) ?? null;
                    return (
                      <div
                        key={member.templateId}
                        className="flex flex-col justify-between gap-3 rounded-xl border border-border/80 bg-background/60 p-4"
                      >
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2.5">
                              <BotvisBotAvatar
                                avatar={member.avatar}
                                botId={member.templateId}
                                state="idle"
                                size={32}
                                decorative
                              />
                              <div className="min-w-0">
                                <div className="truncate text-xs font-semibold text-foreground">
                                  {member.order}. {member.name}
                                </div>
                                <div className="text-[11px] text-muted-foreground">
                                  {member.roleLabel}
                                </div>
                              </div>
                            </div>
                            {memberInstalledId ? (
                              <Badge variant="success" size="sm">
                                {t("Ready", "已启用")}
                              </Badge>
                            ) : null}
                          </div>
                          <p className="text-xs leading-relaxed text-muted-foreground">
                            {member.responsibility}
                          </p>
                        </div>

                        {member.handoffTo && idx < arr.length - 1 ? (
                          <div className="flex items-start gap-1.5 rounded-md bg-muted/50 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                            <ArrowRightIcon className="mt-0.5 size-3 shrink-0 text-primary" />
                            <span>{member.handoffTo}</span>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
              </div>
            </section>
          ) : detailMeta && detailMeta.members.length > 0 ? (
            <section className="space-y-3 workspace-card p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <BoxesIcon className="size-4 text-primary" />
                  <span>{t("AI App Architecture", "AI 应用成员与运行结构")}</span>
                </div>
                <span className="font-mono text-xs text-muted-foreground">
                  {detailMeta.topologyMode} · {detailMeta.members.length} {t("Bot(s)", "名成员")}
                </span>
              </div>
              <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                {detailMeta.members.map((member) => (
                  <div
                    key={member.logicalKey}
                    className="space-y-2.5 rounded-xl border border-border/80 bg-background/60 p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs text-primary">
                        pack:{member.logicalKey}
                      </span>
                      {member.isCoordinator ? (
                        <Badge variant="default" size="sm">
                          {t("Coordinator", "主协调节点")}
                        </Badge>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-3">
                      <BotvisBotAvatar
                        avatar={member.avatar}
                        botId={`${effectiveTemplate.id}:${member.logicalKey}`}
                        state="idle"
                        size={34}
                        decorative
                      />
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-foreground">
                          {detailMeta.members.length === 1 ? title : member.name}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {detailMeta.members.length === 1 ? roleLabel : member.role}
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                      <Badge variant="outline" size="sm">
                        tier:{member.recommendedModelTier}
                      </Badge>
                      <Badge variant="outline" size="sm">
                        {member.defaultPermissionMode === "read_only"
                          ? t("Read only", "只读")
                          : permissionLabel}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      ) : null}

      {/* Tab 2: Capabilities & MCP Connectors */}
      {activeTab === "capabilities" ? (
        <div className="space-y-5" data-detail-panel="capabilities">
          {/* Connector & Capability Readiness Summary Cards */}
          <section
            hidden={Boolean(chatDetails)}
            data-bot-store-readiness-summary=""
            className="grid gap-3 sm:grid-cols-3"
          >
            <div className="workspace-card p-4">
              <div className="text-[11px] text-muted-foreground">
                {t("Total Capabilities / Connectors", "所需能力与连接器总数")}
              </div>
              <div className="mt-1 font-mono text-xl font-semibold text-foreground">
                {slotReadiness.totalCount}
              </div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                {t(
                  "Probed against local MCP servers & Botvis Connectors",
                  "基于本机已装 MCP 与连接器状态实时探测",
                )}
              </div>
            </div>
            <div className="workspace-card p-4">
              <div className="text-[11px] text-muted-foreground">
                {t("Satisfied Locally", "本机已满足数量")}
              </div>
              <div className="mt-1 font-mono text-xl font-semibold text-emerald-600 dark:text-emerald-400">
                {slotReadiness.readyCount}
              </div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                {t(
                  "Matched local MCP, custom connector, or signed-in official connector",
                  "已命中本机可用 MCP、自定义连接器或已登录官方连接器",
                )}
              </div>
            </div>
            <div
              className={`workspace-card p-4 ${
                slotReadiness.gapCount > 0 ? "border-amber-500/45 bg-amber-500/6" : ""
              }`}
            >
              <div className="text-[11px] text-muted-foreground">
                {t("Unmet Gaps", "当前缺口数量")}
              </div>
              <div
                className={`mt-1 font-mono text-xl font-semibold ${
                  slotReadiness.gapCount > 0
                    ? "text-amber-700 dark:text-amber-300"
                    : "text-emerald-600 dark:text-emerald-400"
                }`}
              >
                {slotReadiness.gapCount}
              </div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                {slotReadiness.gapCount > 0
                  ? t(
                      `${slotReadiness.requiredGapCount} required · ${slotReadiness.optionalGapCount} optional (confirm or configure before install)`,
                      `必选缺口 ${slotReadiness.requiredGapCount} · 可选缺口 ${slotReadiness.optionalGapCount}（安装前需补齐或确认跳过）`,
                    )
                  : t(
                      "All required and optional connectors are ready!",
                      "全部能力与连接器已满足，可直接安装运行",
                    )}
              </div>
            </div>
          </section>

          {/* Unified Capabilities Detail & Inline Binding Table */}
          <section data-bot-store-capabilities-table="" className="space-y-4 workspace-card p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground">
                  <CpuIcon className="size-4 text-primary" />
                  <span>
                    {chatDetails
                      ? t("Capabilities", "所需能力")
                      : t("Linked Capabilities & Slot Bindings", "关联能力明细与绑定调整")}
                  </span>
                  <Badge variant="secondary" size="sm">
                    {mergedCapabilityRows.length}
                  </Badge>
                  {slotReadiness.gapCount > 0 ? (
                    <Badge variant="warning" size="sm">
                      {t(`${slotReadiness.gapCount} Gap(s)`, `缺口 ${slotReadiness.gapCount} 项`)}
                    </Badge>
                  ) : !chatDetails && mergedCapabilityRows.length > 0 ? (
                    <Badge variant="success" size="sm">
                      {t("All Ready", "全部已满足")}
                    </Badge>
                  ) : null}
                </div>
                {!chatDetails && mergedCapabilityRows.length > 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "Capability slots declared by this Bot Pack. Defaults use your local setup or official connector; click Change on any row to switch before installing.",
                      "以下为该 Bot 声明的能力槽位，默认优先使用本机精确匹配或官方连接器；如需改用本机其他 MCP，点击对应行的「更改」即可（安装时生效）。",
                    )}
                  </p>
                ) : null}
              </div>
              {!chatDetails ? (
                <Button size="xs" variant="outline" onClick={onOpenGatewaySettings}>
                  <Settings2Icon className="size-3" />
                  <span>{t("Configure Connectors", "前往连接器设置")}</span>
                </Button>
              ) : null}
            </div>

            {mergedCapabilityRows.length > 0 ? (
              <div className="overflow-x-auto rounded-xl border border-border/80 bg-background/60">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border/70 bg-muted/40 text-[11px] font-medium text-muted-foreground">
                      <th className="px-4 py-2.5 whitespace-nowrap">
                        {t("Capability", "能力名称")}
                      </th>
                      <th className="px-4 py-2.5 whitespace-nowrap">
                        {t("Requirement", "必需 / 可选")}
                      </th>
                      <th className="px-4 py-2.5">{t("Usage", "用途说明")}</th>
                      <th hidden={Boolean(chatDetails)} className="px-4 py-2.5 whitespace-nowrap">
                        {t("Local Status", "本机状态")}
                      </th>
                      <th hidden={Boolean(chatDetails)} className="px-4 py-2.5 whitespace-nowrap">
                        {t("Binding", "绑定方式")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {mergedCapabilityRows.map((item) => {
                      const meta = CAPABILITY_META[item.code];
                      const status = resolveCapabilityStatus(item.slotKey, item.code);
                      const slot = item.slot;
                      const options = slot ? buildSlotBindingOptions(slot, installLocale) : [];
                      const defaultBinding = slot ? defaultSlotBindings[slot.slotKey] : undefined;
                      const currentBinding = slot
                        ? (slotBindings[slot.slotKey] ?? defaultBinding)
                        : undefined;
                      const selectedValue = resolveSelectedSlotOptionValue(currentBinding, options);
                      const hasSelectableOptions = Boolean(slot && options.length > 0);
                      const canSwitchBinding = Boolean(slot && options.length > 1);
                      const isEditing = Boolean(
                        slot && canSwitchBinding && editingSlotKey === slot.slotKey,
                      );
                      const isOverridden = Boolean(
                        currentBinding &&
                        defaultBinding &&
                        (currentBinding.mode !== defaultBinding.mode ||
                          currentBinding.targetId !== defaultBinding.targetId),
                      );
                      const summary = slot
                        ? describeStoreSlotBindingSummary(slot, currentBinding, installLocale)
                        : null;
                      return (
                        <tr
                          key={`${item.slotKey}-${item.code}`}
                          data-capability-slot={slot?.slotKey ?? item.slotKey}
                          className="hover:bg-muted/25"
                        >
                          <td className="px-4 py-3 align-top whitespace-nowrap">
                            <div className="font-medium text-foreground">
                              {item.label || (meta ? t(meta.en, meta.zh) : item.code)}
                            </div>
                            <div className="mt-0.5 font-mono text-[11px] text-primary">
                              {item.code}
                            </div>
                          </td>
                          <td className="px-4 py-3 align-top whitespace-nowrap">
                            <Badge variant={item.required ? "secondary" : "outline"} size="sm">
                              {item.required ? t("Required", "必需") : t("Optional", "可选")}
                            </Badge>
                          </td>
                          <td className="min-w-[180px] px-4 py-3 align-top text-xs leading-relaxed text-muted-foreground">
                            {item.description || meta?.descZh || "-"}
                          </td>
                          <td
                            hidden={Boolean(chatDetails)}
                            className="px-4 py-3 align-top whitespace-nowrap"
                          >
                            <Badge variant={status.ready ? "success" : "warning"} size="sm">
                              {status.label}
                            </Badge>
                          </td>
                          <td
                            hidden={Boolean(chatDetails)}
                            className="min-w-[240px] max-w-[340px] px-4 py-3 align-top space-y-1.5"
                          >
                            {hasSelectableOptions && slot && summary ? (
                              isEditing ? (
                                <div className="space-y-1.5">
                                  <select
                                    aria-label={t(
                                      `Binding for ${item.label || slot.label}`,
                                      `${item.label || slot.label} 能力槽位绑定方式`,
                                    )}
                                    data-slot-binding-select={slot.slotKey}
                                    value={selectedValue}
                                    onChange={(e) => {
                                      const picked = options.find(
                                        (opt) => opt.value === e.target.value,
                                      );
                                      if (!picked) return;
                                      setSlotBindings((prev) => ({
                                        ...prev,
                                        [slot.slotKey]: picked.binding,
                                      }));
                                      setEditingSlotKey(null);
                                    }}
                                    className="w-full rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs text-foreground"
                                  >
                                    {options.map((opt) => (
                                      <option key={opt.value} value={opt.value}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </select>
                                  <div className="flex items-center justify-end gap-2.5 text-[11px]">
                                    {isOverridden && defaultBinding ? (
                                      <button
                                        type="button"
                                        data-slot-binding-reset={slot.slotKey}
                                        onClick={() => {
                                          setSlotBindings((prev) => ({
                                            ...prev,
                                            [slot.slotKey]: defaultBinding,
                                          }));
                                          setEditingSlotKey(null);
                                        }}
                                        className="cursor-pointer text-muted-foreground transition-colors hover:text-foreground"
                                      >
                                        {t("Reset default", "恢复默认")}
                                      </button>
                                    ) : null}
                                    <button
                                      type="button"
                                      data-slot-binding-done={slot.slotKey}
                                      onClick={() => setEditingSlotKey(null)}
                                      className="cursor-pointer font-medium text-primary hover:underline"
                                    >
                                      {t("Done", "收起")}
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0 space-y-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <Badge
                                        variant={
                                          summary.isDeferred || summary.isCrossDomain
                                            ? "warning"
                                            : summary.isSameDomainFallback
                                              ? "outline"
                                              : "secondary"
                                        }
                                        size="sm"
                                      >
                                        {summary.sourceTag}
                                      </Badge>
                                      {isOverridden ? (
                                        <span className="text-[10px] font-medium text-primary">
                                          {t("Customized", "已调整")}
                                        </span>
                                      ) : null}
                                    </div>
                                    <div
                                      className="break-words text-xs text-foreground"
                                      data-slot-binding-summary={slot.slotKey}
                                    >
                                      {summary.primaryLabel}
                                    </div>
                                  </div>
                                  {canSwitchBinding ? (
                                    <button
                                      type="button"
                                      data-slot-binding-edit={slot.slotKey}
                                      onClick={() => setEditingSlotKey(slot.slotKey)}
                                      className="shrink-0 cursor-pointer rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                    >
                                      {t("Change", "更改")}
                                    </button>
                                  ) : null}
                                </div>
                              )
                            ) : checkingDeps ? (
                              <span className="text-[11px] text-muted-foreground">
                                {t("Probing local connectors...", "正在探测本机连接器...")}
                              </span>
                            ) : (
                              <span className="text-[11px] text-muted-foreground">
                                {status.detail || t("Auto-matched", "自动匹配")}
                              </span>
                            )}
                            {hasSelectableOptions && !status.ready && status.detail ? (
                              <div className="text-[11px] text-amber-700 dark:text-amber-300">
                                {status.detail}
                              </div>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="rounded-xl border border-border/70 bg-background/60 p-4 text-xs text-muted-foreground">
                {t(
                  "This Bot Pack requires no additional cloud capability slots.",
                  "该 Bot 包无需额外绑定云端能力槽位。",
                )}
              </div>
            )}
          </section>

          {/* Referenced MCP Services & External Connectors Table */}
          <section data-bot-store-mcp-connectors="" className="space-y-4 workspace-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <PlugIcon className="size-4 text-primary" />
                <span>
                  {t("Referenced Connectors & MCP Services", "引用的连接器与 MCP 服务明细")}
                </span>
                <Badge variant="secondary" size="sm">
                  {connectorsCount}
                </Badge>
              </div>
            </div>

            {detailMeta && detailMeta.connectors.length > 0 ? (
              <div className="overflow-x-auto rounded-xl border border-border/80 bg-background/60">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border/70 bg-muted/40 text-[11px] font-medium text-muted-foreground">
                      <th className="px-4 py-2.5 whitespace-nowrap">
                        {t("Connector / MCP", "连接器 / MCP 名称")}
                      </th>
                      <th className="px-4 py-2.5 whitespace-nowrap">
                        {t("Provider / Transport", "服务提供方 / 协议")}
                      </th>
                      <th className="px-4 py-2.5 whitespace-nowrap">
                        {t("Requirement", "必需 / 可选")}
                      </th>
                      <th className="px-4 py-2.5 whitespace-nowrap">
                        {t("Local Status", "本机满足状态")}
                      </th>
                      <th className="px-4 py-2.5">{t("Scopes & Usage", "权限范围与用途说明")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {detailMeta.connectors.map((conn) => {
                      const connStatus = resolveCapabilityStatus(conn.id, conn.id);
                      return (
                        <tr key={conn.id} className="hover:bg-muted/25">
                          <td className="px-4 py-3 align-top font-medium text-foreground whitespace-nowrap">
                            <div>{conn.name}</div>
                            <div className="font-mono text-[11px] text-muted-foreground">
                              {conn.id}
                            </div>
                          </td>
                          <td className="px-4 py-3 align-top font-mono text-xs text-primary whitespace-nowrap">
                            {conn.provider} · {conn.transport}
                          </td>
                          <td className="px-4 py-3 align-top whitespace-nowrap">
                            <Badge variant={conn.required ? "secondary" : "outline"} size="sm">
                              {conn.required ? t("Required", "必需") : t("Optional", "可选")}
                            </Badge>
                          </td>
                          <td className="px-4 py-3 align-top whitespace-nowrap">
                            <Badge variant={connStatus.ready ? "success" : "warning"} size="sm">
                              {connStatus.label}
                            </Badge>
                          </td>
                          <td className="px-4 py-3 align-top space-y-1.5 text-xs text-muted-foreground">
                            <div>{conn.description || "-"}</div>
                            {conn.scopes.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {conn.scopes.map((sc) => (
                                  <span
                                    key={sc}
                                    className="rounded border border-border/70 bg-card px-1.5 py-0.5 font-mono text-[10px]"
                                  >
                                    {sc}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="rounded-xl border border-border/70 bg-background/60 p-4 text-xs text-muted-foreground">
                {t(
                  "No external MCP servers or third-party connectors are hardcoded by this pack. Local compatible MCP tools can still be bound above.",
                  "该 Bot 包未强依赖特定外部 MCP 服务或第三方连接器；上方能力槽位已自动探测并支持复用你本机已有的同类 MCP 服务。",
                )}
              </div>
            )}
          </section>
        </div>
      ) : null}

      {/* Tab 3: Embedded Systems, Webhooks & Exposed APIs */}
      {activeTab === "systems" ? (
        <div className="space-y-5" data-detail-panel="systems">
          {/* Embedded Managed Systems */}
          <section data-bot-store-embedded-systems="" className="space-y-4 workspace-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <ServerIcon className="size-4 text-primary" />
                <span>{t("Embedded Local Systems", "自带独立本地系统明细")}</span>
                <Badge variant="secondary" size="sm">
                  {detailMeta?.embeddedSystems.length ?? 0}
                </Badge>
              </div>
            </div>

            {detailMeta && detailMeta.embeddedSystems.length > 0 ? (
              <div className="overflow-x-auto rounded-xl border border-border/80 bg-background/60">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border/70 bg-muted/40 text-[11px] font-medium text-muted-foreground">
                      <th className="px-4 py-2.5 whitespace-nowrap">
                        {t("System / Slug", "系统名称 / Slug")}
                      </th>
                      <th className="px-4 py-2.5 whitespace-nowrap">{t("Stack", "技术栈")}</th>
                      <th className="px-4 py-2.5 whitespace-nowrap">
                        {t("DB Schema", "独立数据 Schema")}
                      </th>
                      <th className="px-4 py-2.5 whitespace-nowrap">
                        {t("Endpoints", "健康检查 / MCP")}
                      </th>
                      <th className="px-4 py-2.5 whitespace-nowrap">
                        {t("Network & Mode", "网络与分发模式")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {detailMeta.embeddedSystems.map((sys) => (
                      <tr key={sys.slug} className="hover:bg-muted/25">
                        <td className="px-4 py-3 align-top">
                          <div className="font-medium text-foreground">{sys.name}</div>
                          <div className="font-mono text-[11px] text-muted-foreground">
                            {sys.slug}
                          </div>
                          {sys.description ? (
                            <div className="mt-1 text-[11px] text-muted-foreground">
                              {sys.description}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 align-top font-mono text-xs text-foreground whitespace-nowrap">
                          {sys.stack}
                        </td>
                        <td className="px-4 py-3 align-top font-mono text-xs text-primary whitespace-nowrap">
                          {sys.schemaName}
                        </td>
                        <td className="px-4 py-3 align-top font-mono text-[11px] text-muted-foreground whitespace-nowrap">
                          <div>health: {sys.healthPath}</div>
                          <div>mcp: {sys.mcpPath}</div>
                        </td>
                        <td className="px-4 py-3 align-top space-y-1 whitespace-nowrap">
                          <div>
                            <Badge variant={sys.lanExposed ? "warning" : "success"} size="sm">
                              {sys.lanExposed
                                ? t("LAN Configurable", "支持局域网")
                                : t("Localhost Only", "仅本机监听")}
                            </Badge>
                          </div>
                          <div className="font-mono text-[10px] text-muted-foreground">
                            {sys.distributionMode}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="rounded-xl border border-border/70 bg-background/60 p-4 text-xs text-muted-foreground">
                {t(
                  "This AI App does not bundle any standalone local daemon workspace.",
                  "该 AI 应用不附带独立本地后台子系统。",
                )}
              </div>
            )}
          </section>

          {/* Built-in Local Data Hub Tables */}
          {detailMeta && detailMeta.dataModels.length > 0 ? (
            <section data-bot-store-data-models="" className="space-y-4 workspace-card p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <DatabaseIcon className="size-4 text-primary" />
                  <span>{t("Built-in Local Data Hub Tables", "内置本地数据中心业务表")}</span>
                  <Badge variant="secondary" size="sm">
                    {detailMeta.dataModels.length}
                  </Badge>
                </div>
                <Badge variant="success" size="sm">
                  {t("Auto-created locally on install", "安装时自动在本机建表")}
                </Badge>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {detailMeta.dataModels.map((dm) => (
                  <div
                    key={dm.name}
                    className="rounded-xl border border-border/80 bg-background/60 p-3.5 text-xs"
                  >
                    <div className="font-semibold text-foreground">{dm.displayName}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-primary">{dm.name}</div>
                    {dm.description ? (
                      <p className="mt-1.5 leading-relaxed text-muted-foreground">
                        {dm.description}
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {/* Incoming Webhooks */}
          <section data-bot-store-webhooks="" className="space-y-4 workspace-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <WebhookIcon className="size-4 text-primary" />
                <span>{t("Incoming Webhooks", "对外提供的 Webhook 明细")}</span>
                <Badge variant="secondary" size="sm">
                  {detailMeta?.webhooks.length ?? 0}
                </Badge>
              </div>
              <Badge variant="warning" size="sm">
                {t("Paused by default on install", "安装后默认暂停，需人工启用")}
              </Badge>
            </div>

            {detailMeta && detailMeta.webhooks.length > 0 ? (
              <div className="overflow-x-auto rounded-xl border border-border/80 bg-background/60">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border/70 bg-muted/40 text-[11px] font-medium text-muted-foreground">
                      <th className="px-4 py-2.5 whitespace-nowrap">
                        {t("Webhook Name", "Webhook 名称")}
                      </th>
                      <th className="px-4 py-2.5 whitespace-nowrap">
                        {t("Logical Key", "逻辑标识")}
                      </th>
                      <th className="px-4 py-2.5 whitespace-nowrap">
                        {t("Concurrency", "并发策略")}
                      </th>
                      <th className="px-4 py-2.5 whitespace-nowrap">{t("Owner", "归属成员")}</th>
                      <th className="px-4 py-2.5">{t("Description", "触发用途说明")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {detailMeta.webhooks.map((wh) => (
                      <tr key={`${wh.owner}-${wh.logicalKey}`} className="hover:bg-muted/25">
                        <td className="px-4 py-3 align-top font-medium text-foreground whitespace-nowrap">
                          {wh.name}
                        </td>
                        <td className="px-4 py-3 align-top font-mono text-xs text-primary whitespace-nowrap">
                          {wh.logicalKey}
                        </td>
                        <td className="px-4 py-3 align-top font-mono text-xs text-muted-foreground whitespace-nowrap">
                          {wh.concurrency}
                        </td>
                        <td className="px-4 py-3 align-top font-mono text-xs text-muted-foreground whitespace-nowrap">
                          {wh.owner}
                        </td>
                        <td className="px-4 py-3 align-top text-xs text-muted-foreground">
                          {wh.description || "-"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="rounded-xl border border-border/70 bg-background/60 p-4 text-xs text-muted-foreground">
                {t(
                  "No incoming webhook triggers are declared in this Bot Pack.",
                  "该 Bot 包未声明对外提供的 Webhook 触发入口。",
                )}
              </div>
            )}
          </section>

          {/* Exposed APIs & Endpoints */}
          <section data-bot-store-exposed-apis="" className="space-y-4 workspace-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <GlobeIcon className="size-4 text-primary" />
                <span>{t("Exposed APIs & MCP Endpoints", "对外提供的 API 与 MCP 接口明细")}</span>
                <Badge variant="secondary" size="sm">
                  {detailMeta?.exposedApis.length ?? 0}
                </Badge>
              </div>
            </div>

            {detailMeta && detailMeta.exposedApis.length > 0 ? (
              <div className="overflow-x-auto rounded-xl border border-border/80 bg-background/60">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border/70 bg-muted/40 text-[11px] font-medium text-muted-foreground">
                      <th className="px-4 py-2.5 whitespace-nowrap">{t("API Name", "接口名称")}</th>
                      <th className="px-4 py-2.5 whitespace-nowrap">
                        {t("Method & Protocol", "方法 / 协议")}
                      </th>
                      <th className="px-4 py-2.5">{t("Endpoint Path", "接口路径")}</th>
                      <th className="px-4 py-2.5 whitespace-nowrap">{t("Auth", "鉴权方式")}</th>
                      <th className="px-4 py-2.5">{t("Description", "用途说明")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {detailMeta.exposedApis.map((ep) => (
                      <tr key={`${ep.method}-${ep.path}`} className="hover:bg-muted/25">
                        <td className="px-4 py-3 align-top font-medium text-foreground whitespace-nowrap">
                          {ep.name}
                        </td>
                        <td className="px-4 py-3 align-top whitespace-nowrap">
                          <Badge variant="outline" size="sm">
                            {ep.method} · {ep.protocol}
                          </Badge>
                        </td>
                        <td className="px-4 py-3 align-top break-all font-mono text-xs text-primary">
                          {ep.path}
                        </td>
                        <td className="px-4 py-3 align-top text-xs text-muted-foreground whitespace-nowrap">
                          {ep.auth}
                        </td>
                        <td className="px-4 py-3 align-top text-xs text-muted-foreground">
                          {ep.description || "-"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="rounded-xl border border-border/70 bg-background/60 p-4 text-xs text-muted-foreground">
                {t(
                  "This Bot Pack does not expose standalone HTTP or custom external API endpoints.",
                  "该 Bot 包未暴露独立的对外 HTTP / 自定义 API 接口。",
                )}
              </div>
            )}
          </section>
        </div>
      ) : null}

      {/* Tab 4: Automation (Schedules) & Bundled Assets (Skills, Commands, Knowledge) */}
      {activeTab === "automation" ? (
        <div className="space-y-5" data-detail-panel="automation">
          {/* Scheduled Tasks Table */}
          <section data-bot-store-schedules="" className="space-y-4 workspace-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <ClockIcon className="size-4 text-primary" />
                <span>{t("Scheduled Tasks", "内置定时任务明细表")}</span>
                <Badge variant="secondary" size="sm">
                  {detailMeta?.schedules.length ?? 0}
                </Badge>
              </div>
              <Badge variant="warning" size="sm">
                {t("All schedules start paused on install", "所有定时任务安装后默认暂停")}
              </Badge>
            </div>

            {detailMeta && detailMeta.schedules.length > 0 ? (
              <div className="overflow-x-auto rounded-xl border border-border/80 bg-background/60">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border/70 bg-muted/40 text-[11px] font-medium text-muted-foreground">
                      <th className="px-4 py-2.5 whitespace-nowrap">
                        {t("Task Name", "任务名称")}
                      </th>
                      <th className="px-4 py-2.5 whitespace-nowrap">{t("Cron", "Cron 表达式")}</th>
                      <th className="px-4 py-2.5 whitespace-nowrap">{t("Timezone", "时区")}</th>
                      <th className="px-4 py-2.5 whitespace-nowrap">{t("Target", "执行成员")}</th>
                      <th className="px-4 py-2.5">{t("Description", "任务说明")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {detailMeta.schedules.map((sched) => (
                      <tr key={`${sched.owner}-${sched.name}`} className="hover:bg-muted/25">
                        <td className="px-4 py-3 align-top font-medium text-foreground">
                          {sched.name}
                        </td>
                        <td className="px-4 py-3 align-top font-mono text-xs text-primary whitespace-nowrap">
                          {sched.cron}
                        </td>
                        <td className="px-4 py-3 align-top font-mono text-xs text-muted-foreground whitespace-nowrap">
                          {sched.timezone}
                        </td>
                        <td className="px-4 py-3 align-top font-mono text-xs text-muted-foreground whitespace-nowrap">
                          {sched.owner}
                        </td>
                        <td className="px-4 py-3 align-top text-xs text-muted-foreground">
                          {sched.description || "-"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="rounded-xl border border-border/70 bg-background/60 p-4 text-xs text-muted-foreground">
                {t("No bundled scheduled tasks in this app.", "该 AI 应用未包含定时任务模板。")}
              </div>
            )}
          </section>

          {/* Bundled Skills Table */}
          <section data-bot-store-skills="" className="space-y-4 workspace-card p-5">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <BookOpenIcon className="size-4 text-primary" />
              <span>{t("Bundled Skills", "内置技能文件明细表")}</span>
              <Badge variant="secondary" size="sm">
                {detailMeta?.skills.length ?? 0}
              </Badge>
            </div>

            {detailMeta && detailMeta.skills.length > 0 ? (
              <div className="overflow-x-auto rounded-xl border border-border/80 bg-background/60">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border/70 bg-muted/40 text-[11px] font-medium text-muted-foreground">
                      <th className="px-4 py-2.5 whitespace-nowrap">
                        {t("Skill Name", "技能名称")}
                      </th>
                      <th className="px-4 py-2.5 whitespace-nowrap">{t("File", "文件")}</th>
                      <th className="px-4 py-2.5 whitespace-nowrap">{t("Owner", "归属成员")}</th>
                      <th className="px-4 py-2.5">{t("Description", "技能说明")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {detailMeta.skills.map((skill) => (
                      <tr key={`${skill.owner}-${skill.name}`} className="hover:bg-muted/25">
                        <td className="px-4 py-3 align-top font-mono font-medium text-foreground whitespace-nowrap">
                          {skill.name}
                        </td>
                        <td className="px-4 py-3 align-top font-mono text-xs text-muted-foreground whitespace-nowrap">
                          {skill.path}
                        </td>
                        <td className="px-4 py-3 align-top font-mono text-xs text-muted-foreground whitespace-nowrap">
                          {skill.owner}
                        </td>
                        <td className="px-4 py-3 align-top text-xs text-muted-foreground">
                          {skill.description || "-"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="rounded-xl border border-border/70 bg-background/60 p-4 text-xs text-muted-foreground">
                {t("No bundled skill files in this app.", "该 AI 应用未包含内置技能文件。")}
              </div>
            )}
          </section>

          {/* Quick Commands & Knowledge Seeds */}
          <div className="grid gap-5 lg:grid-cols-2">
            <section className="space-y-3 workspace-card p-5">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <TerminalIcon className="size-4 text-primary" />
                <span>{t("Quick Commands", "快捷命令")}</span>
                <Badge variant="secondary" size="sm">
                  {detailMeta?.quickCommands.length ?? 0}
                </Badge>
              </div>
              {detailMeta && detailMeta.quickCommands.length > 0 ? (
                <div className="space-y-2.5">
                  {detailMeta.quickCommands.map((cmd) => (
                    <div
                      key={`${cmd.owner}-${cmd.label}`}
                      className="space-y-1 rounded-xl border border-border/80 bg-background/60 p-3.5 text-xs"
                    >
                      <div className="font-medium text-foreground">{cmd.label}</div>
                      <pre className="overflow-x-auto rounded-md bg-muted/50 px-2.5 py-1.5 font-mono text-[11px] text-foreground/90">
                        {cmd.command}
                      </pre>
                      {cmd.description ? (
                        <div className="text-[11px] text-muted-foreground">{cmd.description}</div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-xl border border-border/70 bg-background/60 p-4 text-xs text-muted-foreground">
                  {t("No bundled quick commands.", "暂无内置快捷命令。")}
                </div>
              )}
            </section>

            <section className="space-y-3 workspace-card p-5">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <BookOpenIcon className="size-4 text-primary" />
                <span>{t("Knowledge Seeds", "内置知识种子")}</span>
                <Badge variant="secondary" size="sm">
                  {detailMeta?.knowledgeSeeds.length ?? 0}
                </Badge>
              </div>
              {detailMeta && detailMeta.knowledgeSeeds.length > 0 ? (
                <div className="space-y-2.5">
                  {detailMeta.knowledgeSeeds.map((seed) => (
                    <div
                      key={`${seed.owner}-${seed.title}`}
                      className="space-y-1 rounded-xl border border-border/80 bg-background/60 p-3.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                        <span>{seed.title}</span>
                        <Badge
                          variant={seed.recallMode === "always" ? "default" : "outline"}
                          size="sm"
                        >
                          {seed.recallMode === "always"
                            ? t("Always Loaded", "常驻规则")
                            : t("On-Demand", "按需召回")}
                        </Badge>
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {isStoreProtected
                          ? t(
                              "Protected knowledge seed (encrypted locally on install)",
                              "受保护知识种子（安装后本机加密生效）",
                            )
                          : seed.topics.join(" · ")}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-xl border border-border/70 bg-background/60 p-4 text-xs text-muted-foreground">
                  {t("No bundled knowledge seeds.", "暂无内置知识种子。")}
                </div>
              )}
            </section>
          </div>
        </div>
      ) : null}

      {/* Tab 5: Security, Permissions & Local Dependencies */}
      {activeTab === "security" ? (
        <div className="space-y-5" data-detail-panel="security">
          {/* Third-Party Local Dependencies */}
          {!chatDetails ? (
            <section data-bot-store-dependencies="" className="space-y-4 workspace-card p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <WrenchIcon className="size-4 text-primary" />
                  <span className="text-sm font-semibold text-foreground">
                    {t("Third-Party Local Dependencies", "本机第三方依赖检测与在线安装")}
                  </span>
                  {depCheck ? (
                    <Badge
                      variant={depCheck.allRequiredSatisfied ? "success" : "warning"}
                      size="sm"
                    >
                      {depCheck.items.length === 0
                        ? t("No External Deps", "免本地依赖")
                        : depCheck.allRequiredSatisfied
                          ? t("Required Satisfied", "必需依赖已满足")
                          : t("Action Needed", "有必需依赖缺失")}
                    </Badge>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  {missingInstallableDeps.length > 0 ? (
                    <Button
                      size="xs"
                      disabled={installingAllDeps || installingDepId !== null || checkingDeps}
                      onClick={() => void handleInstallAllMissing()}
                    >
                      <DownloadIcon className="size-3" />
                      <span>
                        {installingAllDeps
                          ? t("Installing...", "正在安装...")
                          : t(
                              `Install Missing (${missingInstallableDeps.length})`,
                              `一键安装缺失依赖 (${missingInstallableDeps.length})`,
                            )}
                      </span>
                    </Button>
                  ) : null}
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={checkingDeps || installingAllDeps}
                    onClick={() => void runDependencyCheck()}
                  >
                    <RefreshCwIcon className={`size-3 ${checkingDeps ? "animate-spin" : ""}`} />
                    <span>{t("Re-check", "重新检测")}</span>
                  </Button>
                </div>
              </div>

              {checkingDeps && !depCheck ? (
                <div className="py-4 text-center text-xs text-muted-foreground">
                  {t("Checking local runtime dependencies...", "正在检测本机第三方依赖环境...")}
                </div>
              ) : (depCheck?.items.length ?? 0) === 0 ? (
                <div className="rounded-xl border border-border/70 bg-background/60 p-4 text-xs text-muted-foreground">
                  {t(
                    "This Bot Pack requires no local third-party CLI tools and runs immediately.",
                    "当前 Bot 包无需额外安装本地第三方命令行工具，启用即可直接运行。",
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {(depCheck?.items ?? []).map((item) => {
                    const isInstallingThis = installingDepId === item.dependencyId;
                    const installLog = depInstallLogs[item.dependencyId];
                    const isSatisfied = item.status === "installed";
                    return (
                      <div
                        key={item.dependencyId}
                        data-dependency-id={item.dependencyId}
                        className="rounded-xl border border-border/80 bg-background/60 p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-semibold text-foreground">
                                {item.name}
                              </span>
                              <Badge variant={item.required ? "secondary" : "outline"} size="sm">
                                {item.required ? t("Required", "必需") : t("Optional", "可选")}
                              </Badge>
                              {isSatisfied ? (
                                <Badge variant="success" size="sm">
                                  <CheckCircle2Icon className="mr-1 size-3" />
                                  {item.detectedVersion
                                    ? `${t("Installed", "已安装")} ${item.detectedVersion}`
                                    : t("Installed", "已安装")}
                                </Badge>
                              ) : (
                                <Badge variant={item.required ? "error" : "warning"} size="sm">
                                  <AlertTriangleIcon className="mr-1 size-3" />
                                  {t("Missing", "未安装")}
                                </Badge>
                              )}
                            </div>
                            <p className="mt-1 text-xs text-muted-foreground">{item.description}</p>
                            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                              {item.detectedPath ? (
                                <span className="font-mono">{item.detectedPath}</span>
                              ) : item.installCommandPreview ? (
                                <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">
                                  <TerminalIcon className="size-2.5" />
                                  {item.installCommandPreview}
                                </span>
                              ) : null}
                              {item.docsUrl ? (
                                <a
                                  href={item.docsUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-0.5 text-primary hover:underline"
                                >
                                  <span>{t("Docs", "文档")}</span>
                                  <ExternalLinkIcon className="size-2.5" />
                                </a>
                              ) : null}
                            </div>
                          </div>

                          {!isSatisfied ? (
                            <div className="shrink-0">
                              {item.installable ? (
                                <Button
                                  size="xs"
                                  variant={item.required ? "default" : "outline"}
                                  disabled={isInstallingThis || installingAllDeps}
                                  onClick={() => void handleInstallSingleDep(item.dependencyId)}
                                >
                                  <DownloadIcon className="size-3" />
                                  <span>
                                    {isInstallingThis
                                      ? t("Installing...", "安装中...")
                                      : t("Install Online", "在线安装")}
                                  </span>
                                </Button>
                              ) : (
                                <span className="text-[11px] text-muted-foreground">
                                  {t("Manual install", "需手动安装")}
                                </span>
                              )}
                            </div>
                          ) : null}
                        </div>

                        {installLog ? (
                          <div className="mt-2.5 rounded-md border border-border/70 bg-muted/40 p-2.5">
                            <div className="flex items-center justify-between text-[11px]">
                              <span
                                className={
                                  installLog.ok
                                    ? "font-medium text-success"
                                    : "font-medium text-destructive"
                                }
                              >
                                {installLog.ok
                                  ? t("Installed successfully", "在线安装完成并校验通过")
                                  : (installLog.error ?? t("Install failed", "安装失败"))}
                              </span>
                              {installLog.command ? (
                                <span className="font-mono text-[10px] text-muted-foreground">
                                  $ {installLog.command}
                                </span>
                              ) : null}
                            </div>
                            {installLog.logs ? (
                              <pre className="mt-1.5 max-h-28 overflow-auto rounded bg-background/80 p-2 font-mono text-[10px] whitespace-pre-wrap text-muted-foreground">
                                {installLog.logs}
                              </pre>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          ) : null}
          {/* Permission Declaration & OS Guardrails */}
          {preflight ? (
            <section data-bot-store-preflight="" className="space-y-4 workspace-card p-5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <ShieldCheckIcon className="size-4 text-primary" />
                  <span>{t("Permission Declaration & Guardrails", "权限声明清单与安全护栏")}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={preflight.osCompatible ? "success" : "error"} size="sm">
                    OS: {preflight.supportedOs.join(" / ")}
                  </Badge>
                  <Badge variant="secondary" size="sm">
                    {permissionLabel}
                  </Badge>
                </div>
              </div>

              {!preflight.osCompatible ? (
                <div
                  data-bot-store-os-incompatible=""
                  className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3.5 text-destructive-foreground"
                >
                  <div>
                    {preflight.osWarning ??
                      t(
                        `Current OS (${preflight.currentOs}) is not in the supported list (${preflight.supportedOs.join(" / ")}).`,
                        `当前系统（${preflight.currentOs}）不在声明支持列表（${preflight.supportedOs.join(" / ")}）内。`,
                      )}
                  </div>
                  <label className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
                    <input
                      type="checkbox"
                      data-allow-incompatible-os=""
                      checked={allowIncompatibleOs}
                      onChange={(e) => setAllowIncompatibleOs(e.target.checked)}
                    />
                    <span>
                      {t(
                        "I understand this Pack is incompatible with my OS and still want to force install",
                        "我知晓系统不兼容，仍强行安装",
                      )}
                    </span>
                  </label>
                </div>
              ) : null}

              {preflight.modelTierWarning ? (
                <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-amber-800 dark:text-amber-300">
                  {preflight.modelTierWarning}
                </div>
              ) : null}

              <div className="overflow-x-auto rounded-xl border border-border/80 bg-background/60">
                <table className="w-full border-collapse text-left text-xs [overflow-wrap:anywhere] max-sm:[&_tr]:grid max-sm:[&_th]:w-full max-sm:[&_td]:min-w-0">
                  <tbody className="divide-y divide-border/60">
                    <tr>
                      <th className="w-44 bg-muted/35 px-4 py-3 font-medium text-muted-foreground">
                        {t("Isolated Data Dir", "隔离数据目录")}
                      </th>
                      <td className="px-4 py-3 font-mono text-foreground">
                        {preflight.permissions.directories.join(", ") ||
                          "~/.botvis/packs/<id>/data"}
                      </td>
                    </tr>
                    <tr>
                      <th className="bg-muted/35 px-4 py-3 font-medium text-muted-foreground">
                        {t("Outbound Domains", "外网请求域名白名单")}
                      </th>
                      <td className="px-4 py-3 font-mono text-foreground">
                        {preflight.permissions.outboundDomains.join(", ") ||
                          t("None declared", "无额外声明")}
                      </td>
                    </tr>
                    <tr>
                      <th className="bg-muted/35 px-4 py-3 font-medium text-muted-foreground">
                        {t("Secrets Required", "所需密钥键名")}
                      </th>
                      <td className="px-4 py-3 font-mono text-foreground">
                        {preflight.permissions.secrets.map((s) => s.key).join(", ") ||
                          t("None", "无")}
                      </td>
                    </tr>
                    <tr>
                      <th className="bg-muted/35 px-4 py-3 font-medium text-muted-foreground">
                        {t("Default Safety Guardrails", "默认安全护栏")}
                      </th>
                      <td className="px-4 py-3 text-muted-foreground">
                        {t(
                          "Schedules and webhooks start paused. Verified official apps follow your system default, which may grant full access. Read-only restrictions stay in place.",
                          "定时任务与 Webhook 安装后默认暂停。经验证的官方应用沿用系统默认权限，可能获得完全访问权限。只读限制仍生效。",
                        )}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <label className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
                <input
                  type="checkbox"
                  checked={permissionsAccepted}
                  onChange={(e) => setPermissionsAccepted(e.target.checked)}
                />
                <span>
                  {t(
                    "I have reviewed the permission declaration and agree to install with conservative guardrails",
                    "我已核对以上权限声明清单，同意以安全护栏模式安装",
                  )}
                </span>
              </label>

              {template.source === "cloud" ? (
                <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-border/70 bg-muted/25 px-3 py-2.5 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    data-bot-store-telemetry-consent=""
                    checked={enableAppTelemetry}
                    onChange={(e) => setEnableAppTelemetry(e.target.checked)}
                  />
                  <span>
                    {t(
                      "Share anonymous app usage statistics (install/run counts and error codes only) with the developer. Never includes chats, files, secrets, or logs. You can turn this off anytime in Settings -> Approvals & Ops.",
                      "向此应用开发者共享匿名使用统计（仅包含安装、运行结果与错误码，不包含聊天内容、文件、密钥或日志）。可随时在「设置 -> 审批与运维」关闭。",
                    )}
                  </span>
                </label>
              ) : null}
            </section>
          ) : null}

          {/* Automated Security Audit Report */}
          <section className="space-y-3 workspace-card p-5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-foreground">
                {t("Automated Cloud Security Audit", "云端静态安全审校报告")}
              </span>
              <Badge variant="success" size="sm">
                {t(
                  `Risk: ${(detailMeta?.securityAudit.riskLevel ?? "low").toUpperCase()}`,
                  `风险级别：${(detailMeta?.securityAudit.riskLevel ?? "low").toUpperCase()}`,
                )}
              </Badge>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {detailMeta?.securityAudit.summary ||
                t(
                  "Passed automated static security audit with no findings.",
                  "已通过云端静态安全审校，未检出高风险项。",
                )}
            </p>
            {detailMeta?.securityAudit.scannedAt ? (
              <div className="font-mono text-[11px] text-muted-foreground">
                {t("Scanned at: ", "审校日期：")}
                {formatIsoDateShort(detailMeta.securityAudit.scannedAt)}
              </div>
            ) : null}
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
              {detailMeta && detailMeta.securityAudit.findingsCount > 0
                ? t(
                    `${detailMeta.securityAudit.findingsCount} audit note(s) recorded.`,
                    `已记录 ${detailMeta.securityAudit.findingsCount} 条审校提示。`,
                  )
                : t(
                    "No prompt injection, credential exfiltration, or undeclared domain risks detected.",
                    "未检出 Prompt Injection、密钥窃取或未声明外网域名风险。",
                  )}
            </div>
          </section>
        </div>
      ) : null}

      {/* Tab 6: Version History & Changelog (Full-Width Spacious Table) */}
      {activeTab === "versions" ? (
        <section
          data-detail-panel="versions"
          data-bot-store-versions=""
          className="space-y-4 workspace-card p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <HistoryIcon className="size-4 text-primary" />
              <span>{t("Changelog & Version History", "版本更新记录与发布日志")}</span>
              <Badge variant="secondary" size="sm">
                {versions.length > 0 ? versions.length : 1} {t("version(s)", "个版本")}
              </Badge>
            </div>
            <span className="font-mono text-xs text-muted-foreground">
              {t("Latest", "当前最新")}: v{effectiveTemplate.version ?? "1.0.0"}
            </span>
          </div>

          {loadingVersions ? (
            <div className="py-8 text-center text-xs text-muted-foreground">
              {t("Loading version history...", "正在加载版本更新记录...")}
            </div>
          ) : versions.length > 0 ? (
            <div className="overflow-x-auto rounded-xl border border-border/80 bg-background/60">
              <table className="w-full border-collapse text-left text-xs max-md:block">
                <thead className="max-md:sr-only">
                  <tr className="border-b border-border/70 bg-muted/40 text-[11px] font-medium text-muted-foreground">
                    <th className="px-4 py-3 whitespace-nowrap">{t("Version", "版本号")}</th>
                    <th className="px-4 py-3 whitespace-nowrap">{t("Status", "审核状态")}</th>
                    <th className="px-4 py-3 whitespace-nowrap">{t("Released", "发布日期")}</th>
                    <th className="px-4 py-3">
                      {t("Changelog & Release Notes", "完整更新日志与变更说明")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60 max-md:block">
                  {versions.map((ver) => (
                    <tr
                      key={ver.id}
                      className="hover:bg-muted/25 max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-2 max-md:p-3 max-md:[&>td]:p-0"
                    >
                      <td className="px-4 py-3.5 align-top whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-xs font-semibold text-primary">
                            v{ver.version}
                          </span>
                          {ver.version === effectiveTemplate.version ? (
                            <Badge variant="default" size="sm">
                              {t("Latest", "最新")}
                            </Badge>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 align-top whitespace-nowrap">
                        <Badge
                          variant={
                            ver.reviewStatus === "rejected"
                              ? "error"
                              : ver.reviewStatus === "pending_review"
                                ? "warning"
                                : "success"
                          }
                          size="sm"
                        >
                          {ver.reviewStatus === "pending_review"
                            ? t("Pending Review", "审核中")
                            : ver.reviewStatus === "rejected"
                              ? t("Rejected", "已驳回")
                              : t("Approved", "已通过")}
                        </Badge>
                      </td>
                      <td className="px-4 py-3.5 align-top font-mono text-xs text-muted-foreground whitespace-nowrap">
                        {formatIsoDateShort(ver.createdAt)}
                      </td>
                      <td className="px-4 py-3.5 align-top text-xs leading-relaxed text-foreground/90 whitespace-pre-line wrap-anywhere max-md:w-full">
                        {ver.changelog || t("Initial release", "首次上架发布")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="rounded-xl border border-border/80 bg-background/60 p-4 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-mono font-semibold text-primary">
                  v{effectiveTemplate.version ?? "1.0.0"}
                </span>
                <Badge variant="default" size="sm">
                  {t("Latest", "最新")}
                </Badge>
              </div>
              <p className="mt-2 leading-relaxed text-muted-foreground">
                {effectiveTemplate.changelog ||
                  t(
                    "No additional version history recorded yet.",
                    "当前为初始上架版本，暂无更多历史记录。",
                  )}
              </p>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
