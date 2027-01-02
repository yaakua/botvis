import { filterStoreAppVersions } from "@t3tools/client-runtime/bot-store";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { useGT } from "gt-react-native";
import { StoreShortcutIcon } from "./StoreShortcutIcon";
import {
  buildBotDeleteConfirmationCopy,
  formatBotDeleteConfirmationMessage,
  isStoreInstalledAiApp,
} from "@t3tools/client-runtime/bot-source";
import { pickRecommendedStoreApps, type StoreCatalogItem } from "@t3tools/client-runtime/bot-store";
import {
  collectDeveloperDirectoryBotIds,
  resolveVisibleSidebarGroupsForDeveloperDirectory,
} from "@t3tools/client-runtime/developer-center";
import { collectUnreadConversationCountByBotId } from "@t3tools/client-runtime/state/session-center";
import { peekEnvironmentThreadProjection } from "@t3tools/client-runtime/state/threads";
import { type EnvironmentId } from "@t3tools/contracts";
import { StackActions, useFocusEffect, useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated as RNAnimated,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  TextInput,
  type TextInputInstance,
  View,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import Animated from "react-native-reanimated";

import { BreathingStatusDot, useBreathingStatusMotion } from "../../components/BreathingStatusDot";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { useSpringPressScale } from "../../components/ui/MotionPrimitives";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { SearchField } from "../../components/ui/SearchField";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { m } from "../../i18n/messages";
import { cn } from "../../lib/cn";
import { MOBILE_PRESS_SCALE } from "../../lib/designTokens";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadShells, environmentThreads } from "../../state/threads";
import { useAtomValueWhileVisible, useHomeRouteVisible } from "../home/home-route-visibility";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { WorkspaceListHeader } from "../layout/workspace/WorkspaceListHeader";
import type { WorkspaceListHeaderProps } from "../layout/workspace/WorkspaceListHeader.types";
import {
  useWorkspaceTabScrollToTop,
  useWorkspaceTabs,
} from "../layout/workspace/WorkspaceTabsContext";
import type { WorkspaceSearchTab } from "../layout/workspace/workspace-tabs-state";
import { openSettings } from "../settings/settings-navigation";
import { botvisMobileApi } from "./api";
import { BotConversationsSheet } from "./BotConversationsSheet";
import { BotsHeaderControls } from "./BotsHeaderControls";
import {
  DEFAULT_BOT_ID,
  collectSilentScheduleConversationIds,
  createBotGroup,
  deleteBotGroup,
  extractLatestThreadMessagePreviewEntry,
  extractLiveTurnProgressPreview,
  getBotGroupDepth,
  isThreadStatusRunning,
  mergeBotsWithLiveThreads,
  moveBotToGroup,
  normalizePinnedBotIds,
  partitionBotsForSidebar,
  renameBotGroup,
  resolveBotLiveConversationContext,
  resolveBotRowPreview,
  resolveBotRowStatus,
  toggleBotGroupCollapsed,
  type BotRowStatus,
  type CachedThreadMessagePreview,
} from "./botsList.logic";
import {
  BotvisMobileBotAvatar,
  StoreSourceLabel,
  useBotStoreUpdate,
} from "./BotvisMobileBotAvatar";
import { CreateBotSheet } from "./CreateBotSheet";
import { applyCreatedBotGroupSelection } from "./createBot.logic";
import { DemoConversationModal } from "./DemoConversationModal";
import { DemoFirstUseHero } from "./DemoFirstUseHero";
import { DemoModeBanner } from "./DemoModeBanner";
import {
  MobileDeveloperAppsDirectorySection,
  useMobileDeveloperAppsDirectory,
} from "./DeveloperAppsDirectorySection";
import { HostConnectionState } from "./HostConnectionState";
import { useAfterModalDismiss } from "./useAfterModalDismiss";
import {
  createDemoConversation,
  disableBotvisDemoMode,
  enableBotvisDemoMode,
  isBotvisDemoEnvironmentId,
  resolveDefaultDemoConversationId,
  setDemoChatBotId,
} from "./demoWorkspace";
import {
  formatRelativeTime,
  localizeBuiltInBotDescription,
  useBotvisMobileLocale,
  useBotvisMobileText,
} from "./i18n";
import { extractBotConversationIdFromThread } from "./projectIdentity";
import {
  bumpBotvisMobileRefresh,
  markBotvisMobileBotReadOptimistic,
  markBotvisMobileBotUnreadOptimistic,
  markMobileThreadVisited,
  updateBotvisMobileSidebarPreferences,
  useAllMobileThreadLastVisitedAt,
  useBotvisMobileAppearance,
  useBotvisMobileLocalReadState,
  useBotvisMobileSidebarPreferences,
  useBotvisWorkspaceSnapshotView,
  useCreateBotSheetRequestVersion,
  useEnsureBotvisProjects,
  useOpenBotConversation,
  usePrimaryBotvisEnvironment,
} from "./state";
import type { BotRosterItem, BotSidebarGroup, Conversation } from "./types";

interface EnrichedBotEntry {
  readonly bot: BotRosterItem;
  readonly runningCount: number;
  readonly waitingCount: number;
  readonly isUnread: boolean;
  readonly isCurrent: boolean;
  readonly rowStatus: BotRowStatus;
  readonly activeConversationTitle: string | null;
  readonly previewText: string;
  readonly lastActivityIso: string | null;
  readonly conversations: ReadonlyArray<Conversation>;
}

const MAX_LIVE_RUNNING_BOT_SUBSCRIPTIONS = 6;
const LIVE_RUNNING_PREVIEW_THROTTLE_MS = 200;
const ACTIVE_RUNNING_BOTS_REFRESH_INTERVAL_MS = 4_000;

function resolveErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function createGroupId(): string {
  return `grp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

type GroupDialogState =
  | { readonly mode: "create"; readonly parentId: string | null; readonly parentName?: string }
  | { readonly mode: "rename"; readonly groupId: string; readonly initialName: string };

function resolveBotAttentionCompactLabel(
  bot: Pick<BotRosterItem, "approvals" | "needsAction" | "pendingConfirmations">,
  count: number,
  t: (en: string, zh: string) => string,
): string {
  const pendingConfirmations = bot.pendingConfirmations ?? 0;
  if (pendingConfirmations > 0 && bot.approvals === 0 && bot.needsAction === 0) {
    return pendingConfirmations > 1
      ? t("{count} to confirm", "{count} 待确认").replace("{count}", String(pendingConfirmations))
      : t("To confirm", "待确认");
  }
  if (bot.approvals > 0 && bot.needsAction === 0 && pendingConfirmations === 0) {
    return bot.approvals > 1
      ? t("{count} approvals", "{count} 待我批准").replace("{count}", String(bot.approvals))
      : t("Needs approval", "等待我批准");
  }
  return count > 1
    ? t("{count} pending", "{count} 待处理").replace("{count}", String(count))
    : t("Action", "待处理");
}

function StoreBotActivityBadge(props: {
  readonly botId: string;
  readonly status: BotRowStatus;
  readonly variant: "row" | "pinned";
}) {
  const hasUpdate = useBotStoreUpdate(props.botId);
  return <BotAvatarCornerBadge status={props.status} variant={props.variant} below={hasUpdate} />;
}

function BotAvatarCornerBadge(props: {
  readonly below?: boolean;
  readonly status: BotRowStatus;
  readonly variant: "row" | "pinned";
}) {
  const position = props.below
    ? "-bottom-0.5 -right-0.5"
    : props.variant === "pinned"
      ? "top-0.5 right-0.5"
      : "-top-0.5 -right-0.5";
  const { kind, count } = props.status;
  if (kind === "idle") {
    return null;
  }

  if (kind === "running" || kind === "waiting") {
    return (
      <View
        pointerEvents="none"
        className={cn(
          "absolute items-center justify-center rounded-full border-2 border-screen bg-screen",
          position,
        )}
      >
        {kind === "running" ? (
          <BreathingStatusDot size={8} dotClassName="bg-adaptive-sky-600-400" />
        ) : (
          <View className="size-2 rounded-full bg-foreground-tertiary" />
        )}
      </View>
    );
  }

  if (kind === "attention") {
    if (props.variant === "pinned" && count > 0) {
      return (
        <View
          pointerEvents="none"
          className={cn(
            "absolute right-0 min-w-[16px] items-center justify-center rounded-full border-2 border-screen bg-amber-500 px-1",
            props.below ? "bottom-0" : "top-0",
          )}
        >
          <Text
            allowFontScaling={false}
            className="font-t3-bold text-[9px] leading-tight text-white"
          >
            {count > 99 ? "99+" : String(count)}
          </Text>
        </View>
      );
    }
    return (
      <View
        pointerEvents="none"
        className={cn(
          "absolute size-2.5 rounded-full border-2 border-screen bg-amber-500",
          position,
        )}
      />
    );
  }

  return (
    <View
      pointerEvents="none"
      className={cn(
        "absolute size-2.5 rounded-full border-2 border-screen bg-emerald-500",
        position,
      )}
    />
  );
}

function BotStatusPill(props: {
  readonly bot: Pick<BotRosterItem, "approvals" | "needsAction" | "pendingConfirmations">;
  readonly status: BotRowStatus;
}) {
  const t = useBotvisMobileText();
  const { kind, count } = props.status;
  const { animated, pillOpacity } = useBreathingStatusMotion(kind === "running");

  if (kind === "idle") {
    return null;
  }

  if (kind === "running") {
    return (
      <RNAnimated.View style={animated ? { opacity: pillOpacity } : undefined}>
        <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-adaptive-sky-500-a12-a16 px-1.5 py-0.5">
          <BreathingStatusDot size={6} dotClassName="bg-adaptive-sky-600-400" />
          <Text textRole="micro" className="font-t3-medium text-adaptive-sky-700-300">
            {count > 1
              ? t("{count} Running", "{count} 处理中").replace("{count}", String(count))
              : t("Running", "处理中")}
          </Text>
        </View>
      </RNAnimated.View>
    );
  }

  if (kind === "waiting") {
    return (
      <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-subtle px-1.5 py-0.5">
        <View className="size-1.5 shrink-0 rounded-full bg-foreground-tertiary" />
        <Text textRole="micro" className="font-t3-medium text-foreground-muted">
          {count > 1
            ? t("{count} Waiting", "{count} 等待中").replace("{count}", String(count))
            : t("Waiting", "等待中")}
        </Text>
      </View>
    );
  }

  if (kind === "attention") {
    return (
      <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-adaptive-amber-500-a12-a16 px-1.5 py-0.5">
        <View className="size-1.5 shrink-0 rounded-full bg-adaptive-amber-700-400" />
        <Text textRole="micro" className="font-t3-medium text-adaptive-amber-700-300">
          {resolveBotAttentionCompactLabel(props.bot, count, t)}
        </Text>
      </View>
    );
  }

  return (
    <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-adaptive-emerald-500-a12-a16 px-1.5 py-0.5">
      <View className="size-1.5 shrink-0 rounded-full bg-adaptive-emerald-600-400" />
      <Text textRole="micro" className="font-t3-medium text-adaptive-emerald-700-300">
        {count > 1
          ? t("{count} Unread", "{count} 未读").replace("{count}", String(count))
          : t("Unread", "未读")}
      </Text>
    </View>
  );
}

function PinnedBotCompactStatus(props: {
  readonly bot: Pick<BotRosterItem, "approvals" | "needsAction" | "pendingConfirmations">;
  readonly status: BotRowStatus;
}) {
  const t = useBotvisMobileText();
  const { kind, count } = props.status;
  const { animated, pillOpacity } = useBreathingStatusMotion(kind === "running");
  if (kind === "idle") {
    return null;
  }

  if (kind === "running") {
    return (
      <RNAnimated.View style={animated ? { opacity: pillOpacity } : undefined}>
        <View className="flex-row items-center justify-center gap-1">
          <BreathingStatusDot size={6} dotClassName="bg-adaptive-sky-600-400" />
          <Text
            textRole="micro"
            numberOfLines={1}
            className="shrink font-t3-medium text-adaptive-sky-700-300"
          >
            {count > 1
              ? t("{count} running", "{count} 处理中").replace("{count}", String(count))
              : t("Running", "处理中")}
          </Text>
        </View>
      </RNAnimated.View>
    );
  }

  if (kind === "waiting") {
    return (
      <View className="flex-row items-center justify-center gap-1">
        <View className="size-1.5 shrink-0 rounded-full bg-foreground-tertiary" />
        <Text
          textRole="micro"
          numberOfLines={1}
          className="shrink font-t3-medium text-foreground-muted"
        >
          {count > 1
            ? t("{count} waiting", "{count} 等待中").replace("{count}", String(count))
            : t("Waiting", "等待中")}
        </Text>
      </View>
    );
  }

  if (kind === "attention") {
    return (
      <View className="flex-row items-center justify-center gap-1">
        <View className="size-1.5 shrink-0 rounded-full bg-adaptive-amber-700-400" />
        <Text
          textRole="micro"
          numberOfLines={1}
          className="shrink font-t3-medium text-adaptive-amber-700-300"
        >
          {resolveBotAttentionCompactLabel(props.bot, count, t)}
        </Text>
      </View>
    );
  }

  return (
    <View className="flex-row items-center justify-center gap-1">
      <View className="size-1.5 shrink-0 rounded-full bg-adaptive-emerald-600-400" />
      <Text
        textRole="micro"
        numberOfLines={1}
        className="shrink font-t3-medium text-adaptive-emerald-700-300"
      >
        {count > 1
          ? t("{count} unread", "{count} 未读").replace("{count}", String(count))
          : t("Unread", "未读")}
      </Text>
    </View>
  );
}

function PinnedBotTile(props: {
  readonly entry: EnrichedBotEntry;
  readonly busy: boolean;
  readonly showPinBadge?: boolean;
  readonly inGroup?: boolean;
  readonly onPress: () => void;
  readonly onLongPress: () => void;
}) {
  const { entry, busy, showPinBadge, inGroup } = props;
  const { bot, rowStatus } = entry;
  const isHighlighted =
    rowStatus.kind === "unread" || rowStatus.kind === "running" || rowStatus.kind === "attention";
  const pressScale = useSpringPressScale(MOBILE_PRESS_SCALE.button, busy);

  return (
    <View className="w-1/4 px-1">
      <Animated.View style={pressScale.animatedStyle}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={bot.name}
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          onPressIn={pressScale.onPressIn}
          onPressOut={pressScale.onPressOut}
          onPress={props.onPress}
          onLongPress={props.onLongPress}
          delayLongPress={320}
          className={cn(
            "relative items-center gap-1.5 rounded-2xl px-1 py-2.5 active:bg-subtle/70",
            inGroup ? "border border-border-subtle bg-screen" : "bg-card",
            rowStatus.kind === "attention" && "bg-adaptive-amber-500-a12-a16",
            busy && "opacity-60",
          )}
        >
          {showPinBadge ? (
            <View
              pointerEvents="none"
              className="absolute top-1.5 left-1.5 items-center justify-center opacity-70"
            >
              <SymbolView name="pin" size={10} tintColorClassName="accent-icon-muted" />
            </View>
          ) : null}
          <View className="relative size-[44px] items-center justify-center">
            <BotvisMobileBotAvatar
              avatar={bot.avatar}
              botId={bot.id}
              size={42}
              state={rowStatus.characterState}
              storeApp={isStoreInstalledAiApp(bot)}
            />
            {isStoreInstalledAiApp(bot) && rowStatus.kind !== "idle" ? (
              <StoreBotActivityBadge botId={bot.id} status={rowStatus} variant="pinned" />
            ) : (
              <BotAvatarCornerBadge status={rowStatus} variant="pinned" />
            )}
          </View>

          <Text
            textRole="footnote"
            numberOfLines={1}
            className={cn(
              "w-full text-center text-[12px] leading-tight text-foreground",
              isHighlighted ? "font-t3-bold" : "font-t3-medium",
            )}
          >
            {bot.name}
          </Text>
          {isStoreInstalledAiApp(bot) ? <StoreSourceLabel /> : null}

          <PinnedBotCompactStatus bot={bot} status={rowStatus} />
        </Pressable>
      </Animated.View>
    </View>
  );
}

function BotListRow(props: {
  readonly entry: EnrichedBotEntry;
  readonly locale: "zh" | "en";
  readonly busy: boolean;
  readonly isLast: boolean;
  readonly isPinned?: boolean;
  readonly compactIndent?: boolean;
  readonly onPress: () => void;
  readonly onLongPress: () => void;
}) {
  const { entry, locale, busy, isLast, isPinned, compactIndent } = props;
  const { bot, rowStatus } = entry;
  const timeLabel =
    rowStatus.kind === "idle" && entry.lastActivityIso
      ? formatRelativeTime(entry.lastActivityIso, locale)
      : null;
  const isHighlighted =
    rowStatus.kind === "unread" || rowStatus.kind === "running" || rowStatus.kind === "attention";
  const isAttention = rowStatus.kind === "attention";
  const isRunning = rowStatus.kind === "running";
  const showActiveConversationTitle =
    isRunning &&
    entry.activeConversationTitle !== null &&
    entry.activeConversationTitle.trim().toLowerCase() !== entry.previewText.trim().toLowerCase();
  const pressScale = useSpringPressScale(MOBILE_PRESS_SCALE.row, busy);

  return (
    <Animated.View style={pressScale.animatedStyle}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={bot.name}
        accessibilityState={{ disabled: busy, selected: entry.isCurrent }}
        disabled={busy}
        onPressIn={pressScale.onPressIn}
        onPressOut={pressScale.onPressOut}
        onPress={props.onPress}
        onLongPress={props.onLongPress}
        delayLongPress={320}
        className={cn(
          "min-h-[72px] flex-row items-center gap-3 border-b border-border-subtle py-3 active:bg-subtle/75",
          compactIndent ? "px-2.5" : "px-4",
          isLast && "border-b-0",
          isAttention && "bg-adaptive-amber-500-a12-a16",
          !isAttention && entry.isCurrent && "bg-subtle/60",
          busy && "opacity-60",
        )}
      >
        <View className="relative shrink-0">
          <BotvisMobileBotAvatar
            avatar={bot.avatar}
            botId={bot.id}
            size={44}
            state={rowStatus.characterState}
            storeApp={isStoreInstalledAiApp(bot)}
          />
          {isStoreInstalledAiApp(bot) && rowStatus.kind !== "idle" ? (
            <StoreBotActivityBadge botId={bot.id} status={rowStatus} variant="row" />
          ) : (
            <BotAvatarCornerBadge status={rowStatus} variant="row" />
          )}
        </View>

        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-center justify-between gap-2">
            <View className="min-w-0 flex-1 flex-row items-center gap-1">
              {isPinned ? (
                <SymbolView name="pin" size={11} tintColorClassName="accent-primary-text" />
              ) : null}
              <Text
                textRole="body"
                numberOfLines={1}
                className={cn(
                  "min-w-0 shrink text-foreground",
                  isHighlighted || entry.isCurrent ? "font-t3-bold" : "font-t3-medium",
                )}
              >
                {bot.name}
              </Text>
            </View>

            <View className="shrink-0 flex-row items-center gap-1.5">
              <BotStatusPill bot={bot} status={rowStatus} />
              {timeLabel ? (
                <Text textRole="micro" className="text-foreground-tertiary">
                  {timeLabel}
                </Text>
              ) : null}
            </View>
          </View>

          {showActiveConversationTitle ? (
            <Text
              textRole="caption"
              numberOfLines={1}
              className="font-t3-medium text-foreground-secondary"
            >
              {entry.activeConversationTitle}
            </Text>
          ) : null}

          <View className="min-w-0 flex-row items-center gap-1">
            {isStoreInstalledAiApp(bot) ? <StoreSourceLabel /> : null}
            <Text
              textRole="footnote"
              numberOfLines={1}
              className={cn(
                "min-w-0 shrink",
                isRunning
                  ? "text-adaptive-sky-700-300"
                  : isAttention
                    ? "text-adaptive-amber-700-300"
                    : rowStatus.kind === "unread"
                      ? "text-foreground-secondary"
                      : "text-foreground-muted",
              )}
            >
              {entry.previewText}
            </Text>
          </View>
        </View>
      </Pressable>
    </Animated.View>
  );
}

function BotActionSheetModal(props: {
  readonly entry: EnrichedBotEntry | null;
  readonly environmentId: EnvironmentId | null;
  readonly isPinned: boolean;
  readonly isDefaultBot: boolean;
  readonly isDeveloperApp?: boolean | undefined;
  readonly hasGroups: boolean;
  readonly inGroup: boolean;
  readonly onClose: () => void;
  readonly onDismiss?: (() => void) | undefined;
  readonly onNewConversation: (bot: BotRosterItem) => void;
  readonly onOpenHistory: (bot: BotRosterItem) => void;
  readonly onTogglePin: (bot: BotRosterItem) => void;
  readonly onMoveToGroup: (bot: BotRosterItem) => void;
  readonly onRemoveFromGroup: (bot: BotRosterItem) => void;
  readonly onMarkRead: (bot: BotRosterItem) => void;
  readonly onMarkUnread: (bot: BotRosterItem) => void;
  readonly onEditBot: (bot: BotRosterItem) => void;
  readonly onDeleteBot: (bot: BotRosterItem) => void;
}) {
  const t = useBotvisMobileText();
  const entry = props.entry;
  const bot = entry?.bot ?? null;
  const [proactiveEnabled, setProactiveEnabled] = useState<boolean | null>(true);
  const [proactiveSaving, setProactiveSaving] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads proactive assistant toggle state when default Bot action sheet opens
  useEffect(() => {
    if (!entry || !props.isDefaultBot || !props.environmentId) return;
    let cancelled = false;
    void botvisMobileApi
      .getProactiveAssistantConfig(props.environmentId, DEFAULT_BOT_ID)
      .then((res) => {
        if (!cancelled && res) {
          setProactiveEnabled(res.enabled);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [entry, props.environmentId, props.isDefaultBot]);

  const handleToggleProactive = (checked: boolean) => {
    if (!props.environmentId || !props.isDefaultBot || proactiveSaving) return;
    const prev = proactiveEnabled;
    void Haptics.selectionAsync().catch(() => {});
    setProactiveEnabled(checked);
    setProactiveSaving(true);
    void botvisMobileApi
      .updateProactiveAssistantConfig(props.environmentId, {
        botId: DEFAULT_BOT_ID,
        enabled: checked,
      })
      .then((res) => {
        setProactiveEnabled(res.enabled);
      })
      .catch(() => {
        setProactiveEnabled(prev);
      })
      .finally(() => {
        setProactiveSaving(false);
      });
  };
  const canMarkRead = Boolean(entry?.isUnread);
  const canMarkUnread = Boolean(
    entry &&
    !entry.isUnread &&
    entry.rowStatus.kind !== "running" &&
    entry.rowStatus.kind !== "waiting" &&
    entry.rowStatus.kind !== "attention" &&
    entry.bot.lastCompletedAt,
  );

  return (
    <Modal
      visible={entry !== null}
      transparent
      animationType="fade"
      onRequestClose={props.onClose}
      onDismiss={props.onDismiss}
    >
      {entry !== null ? (
        <View className="flex-1 justify-end bg-backdrop">
          <Pressable className="flex-1" onPress={props.onClose} />
          <View className="rounded-t-[26px] border-t border-border bg-sheet">
            <SafeAreaView edges={["bottom", "left", "right"]}>
              <View className="px-4 pt-3 pb-4">
                {bot && entry ? (
                  <View className="gap-2">
                    <View className="flex-row items-center gap-2.5 px-2 pb-1.5">
                      <BotvisMobileBotAvatar
                        avatar={bot.avatar}
                        botId={bot.id}
                        size={32}
                        state={entry.rowStatus.characterState}
                        storeApp={isStoreInstalledAiApp(bot)}
                        storeBadgeBorderClassName="border-sheet"
                      />
                      <View className="min-w-0 flex-1 flex-row items-center gap-1">
                        <Text
                          textRole="body"
                          numberOfLines={1}
                          className="shrink font-t3-bold text-foreground"
                        >
                          {bot.name}
                        </Text>
                        {isStoreInstalledAiApp(bot) ? <StoreSourceLabel /> : null}
                      </View>
                    </View>

                    <View className="overflow-hidden rounded-2xl border border-border-subtle bg-card">
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          props.onClose();
                          props.onNewConversation(bot);
                        }}
                        className="flex-row items-center gap-3 px-4 py-3.5 active:bg-subtle"
                      >
                        <SymbolView name="plus.bubble" size={18} tintColorClassName="accent-icon" />
                        <Text textRole="body" className="font-t3-medium text-foreground">
                          {t("New Chat", "新建对话")}
                        </Text>
                      </Pressable>

                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          props.onClose();
                          props.onOpenHistory(bot);
                        }}
                        className="flex-row items-center gap-3 border-t border-border-subtle px-4 py-3.5 active:bg-subtle"
                      >
                        <SymbolView
                          name="bubble.left.and.bubble.right"
                          size={18}
                          tintColorClassName="accent-icon"
                        />
                        <Text textRole="body" className="font-t3-medium text-foreground">
                          {t("History ({count})", "历史会话 ({count})").replace(
                            "{count}",
                            String(entry.conversations.length),
                          )}
                        </Text>
                      </Pressable>

                      {props.isDefaultBot && props.environmentId ? (
                        <View className="flex-row items-center gap-3 border-t border-border-subtle px-4 py-3">
                          <SymbolView
                            name="bell.badge"
                            size={18}
                            tintColorClassName="accent-icon"
                          />
                          <View className="min-w-0 flex-1">
                            <Text textRole="body" className="font-t3-medium text-foreground">
                              {t("Proactive Assistant", "主动助手")}
                            </Text>
                            <Text
                              textRole="micro"
                              numberOfLines={1}
                              className="text-foreground-muted"
                            >
                              {proactiveEnabled === false
                                ? t("Paused · toggle on anytime", "已关闭，可随时开启")
                                : t("On by default · toggle off here", "默认已开启，可在此关闭")}
                            </Text>
                          </View>
                          <ThemedSwitch
                            accessibilityLabel={t("Proactive Assistant", "主动助手")}
                            value={proactiveEnabled !== false}
                            disabled={proactiveEnabled === null || proactiveSaving}
                            onValueChange={(value) => void handleToggleProactive(value)}
                          />
                        </View>
                      ) : null}

                      {!props.isDefaultBot && !props.isDeveloperApp ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => {
                            props.onClose();
                            props.onTogglePin(bot);
                          }}
                          className="flex-row items-center gap-3 border-t border-border-subtle px-4 py-3.5 active:bg-subtle"
                        >
                          <SymbolView
                            name={props.isPinned ? "pin.slash" : "pin"}
                            size={18}
                            tintColorClassName="accent-icon"
                          />
                          <Text textRole="body" className="font-t3-medium text-foreground">
                            {props.isPinned ? t("Unpin Bot", "取消置顶") : t("Pin Bot", "置顶 Bot")}
                          </Text>
                        </Pressable>
                      ) : null}

                      {!props.isPinned && !props.isDeveloperApp && props.hasGroups ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => {
                            props.onClose();
                            props.onMoveToGroup(bot);
                          }}
                          className="flex-row items-center gap-3 border-t border-border-subtle px-4 py-3.5 active:bg-subtle"
                        >
                          <SymbolView name="folder" size={18} tintColorClassName="accent-icon" />
                          <Text textRole="body" className="font-t3-medium text-foreground">
                            {t("Move to Group...", "移至分组...")}
                          </Text>
                        </Pressable>
                      ) : null}

                      {!props.isPinned && !props.isDeveloperApp && props.inGroup ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => {
                            props.onClose();
                            props.onRemoveFromGroup(bot);
                          }}
                          className="flex-row items-center gap-3 border-t border-border-subtle px-4 py-3.5 active:bg-subtle"
                        >
                          <SymbolView
                            name="folder"
                            size={18}
                            tintColorClassName="accent-icon-muted"
                          />
                          <Text textRole="body" className="font-t3-medium text-foreground">
                            {t("Remove from Group", "移出分组")}
                          </Text>
                        </Pressable>
                      ) : null}

                      {canMarkRead ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => {
                            props.onClose();
                            props.onMarkRead(bot);
                          }}
                          className="flex-row items-center gap-3 border-t border-border-subtle px-4 py-3.5 active:bg-subtle"
                        >
                          <SymbolView
                            name="checkmark.circle"
                            size={18}
                            tintColorClassName="accent-icon"
                          />
                          <Text textRole="body" className="font-t3-medium text-foreground">
                            {t("Mark as Read", "标为已读")}
                          </Text>
                        </Pressable>
                      ) : canMarkUnread ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => {
                            props.onClose();
                            props.onMarkUnread(bot);
                          }}
                          className="flex-row items-center gap-3 border-t border-border-subtle px-4 py-3.5 active:bg-subtle"
                        >
                          <SymbolView
                            name="circle.fill"
                            size={14}
                            tintColorClassName="accent-emerald-500"
                          />
                          <Text textRole="body" className="font-t3-medium text-foreground">
                            {t("Mark as Unread", "标为未读")}
                          </Text>
                        </Pressable>
                      ) : null}

                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          props.onClose();
                          props.onEditBot(bot);
                        }}
                        className="flex-row items-center gap-3 border-t border-border-subtle px-4 py-3.5 active:bg-subtle"
                      >
                        <SymbolView
                          name="slider.horizontal.3"
                          size={18}
                          tintColorClassName="accent-icon"
                        />
                        <Text textRole="body" className="font-t3-medium text-foreground">
                          {t("Edit Bot", "编辑 Bot")}
                        </Text>
                      </Pressable>

                      {!props.isDefaultBot ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => {
                            props.onClose();
                            props.onDeleteBot(bot);
                          }}
                          className="flex-row items-center gap-3 border-t border-border-subtle px-4 py-3.5 active:bg-subtle"
                        >
                          <SymbolView
                            name="trash"
                            size={18}
                            tintColorClassName="accent-danger-foreground"
                          />
                          <Text textRole="body" className="font-t3-medium text-danger-foreground">
                            {t("Delete Bot", "删除 Bot")}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>

                    <Pressable
                      accessibilityRole="button"
                      onPress={props.onClose}
                      className="items-center rounded-2xl border border-border-subtle bg-card py-3.5 active:bg-subtle"
                    >
                      <Text textRole="body" className="font-t3-medium text-foreground-muted">
                        {t("Cancel", "取消")}
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            </SafeAreaView>
          </View>
        </View>
      ) : null}
    </Modal>
  );
}

function GroupActionSheetModal(props: {
  readonly group: BotSidebarGroup | null;
  readonly depth: 1 | 2 | null;
  readonly onClose: () => void;
  readonly onDismiss?: (() => void) | undefined;
  readonly onNewSubgroup: (group: BotSidebarGroup) => void;
  readonly onRename: (group: BotSidebarGroup) => void;
  readonly onToggleCollapse: (group: BotSidebarGroup) => void;
  readonly onDelete: (group: BotSidebarGroup) => void;
}) {
  const t = useBotvisMobileText();
  const group = props.group;

  return (
    <Modal
      visible={group !== null}
      transparent
      animationType="fade"
      onRequestClose={props.onClose}
      onDismiss={props.onDismiss}
    >
      {group !== null ? (
        <View className="flex-1 justify-end bg-backdrop">
          <Pressable className="flex-1" onPress={props.onClose} />
          <View className="rounded-t-[26px] border-t border-border bg-sheet">
            <SafeAreaView edges={["bottom", "left", "right"]}>
              <View className="px-4 pt-3 pb-4">
                {group ? (
                  <View className="gap-2">
                    <View className="flex-row items-center gap-2 px-2 pb-1.5">
                      <SymbolView name="folder.fill" size={18} tintColorClassName="accent-icon" />
                      <Text
                        textRole="body"
                        numberOfLines={1}
                        className="font-t3-bold text-foreground"
                      >
                        {group.name}
                      </Text>
                    </View>

                    <View className="overflow-hidden rounded-2xl border border-border-subtle bg-card">
                      {props.depth === 1 ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => {
                            props.onClose();
                            props.onNewSubgroup(group);
                          }}
                          className="flex-row items-center gap-3 px-4 py-3.5 active:bg-subtle"
                        >
                          <SymbolView
                            name="folder.badge.plus"
                            size={18}
                            tintColorClassName="accent-icon"
                          />
                          <Text textRole="body" className="font-t3-medium text-foreground">
                            {t("New Subgroup", "新建子分组")}
                          </Text>
                        </Pressable>
                      ) : null}

                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          props.onClose();
                          props.onRename(group);
                        }}
                        className={cn(
                          "flex-row items-center gap-3 px-4 py-3.5 active:bg-subtle",
                          props.depth === 1 && "border-t border-border-subtle",
                        )}
                      >
                        <SymbolView name="pencil" size={18} tintColorClassName="accent-icon" />
                        <Text textRole="body" className="font-t3-medium text-foreground">
                          {t("Rename Group", "重命名分组")}
                        </Text>
                      </Pressable>

                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          props.onClose();
                          props.onToggleCollapse(group);
                        }}
                        className="flex-row items-center gap-3 border-t border-border-subtle px-4 py-3.5 active:bg-subtle"
                      >
                        <SymbolView
                          name={group.collapsed ? "chevron.down" : "chevron.right"}
                          size={16}
                          tintColorClassName="accent-icon"
                        />
                        <Text textRole="body" className="font-t3-medium text-foreground">
                          {group.collapsed
                            ? t("Expand Group", "展开分组")
                            : t("Collapse Group", "收起分组")}
                        </Text>
                      </Pressable>

                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          props.onClose();
                          props.onDelete(group);
                        }}
                        className="flex-row items-center gap-3 border-t border-border-subtle px-4 py-3.5 active:bg-subtle"
                      >
                        <SymbolView name="trash" size={18} tintColor="#e54826" />
                        <Text textRole="body" className="font-t3-medium text-[#e54826]">
                          {t("Delete Group", "删除分组")}
                        </Text>
                      </Pressable>
                    </View>

                    <Pressable
                      accessibilityRole="button"
                      onPress={props.onClose}
                      className="items-center rounded-2xl border border-border-subtle bg-card py-3.5 active:bg-subtle"
                    >
                      <Text textRole="body" className="font-t3-medium text-foreground-muted">
                        {t("Cancel", "取消")}
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            </SafeAreaView>
          </View>
        </View>
      ) : null}
    </Modal>
  );
}

function GroupNameModal(props: {
  readonly dialog: GroupDialogState | null;
  readonly value: string;
  readonly onChangeText: (text: string) => void;
  readonly onClose: () => void;
  readonly onSubmit: () => void;
}) {
  const t = useBotvisMobileText();
  const { dialog, value } = props;
  const canSubmit = value.trim().length > 0;

  return (
    <Modal
      visible={dialog !== null}
      transparent
      animationType="fade"
      onRequestClose={props.onClose}
    >
      {dialog !== null ? (
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          className="flex-1 justify-end bg-backdrop"
        >
          <Pressable className="flex-1" onPress={props.onClose} />
          <View className="rounded-t-[26px] border-t border-border bg-sheet">
            <SafeAreaView edges={["bottom", "left", "right"]}>
              <View className="gap-3 px-4 pt-4 pb-4">
                <View className="gap-1 px-1">
                  <Text textRole="headline" className="font-t3-bold text-foreground">
                    {dialog?.mode === "rename"
                      ? t("Rename Group", "重命名分组")
                      : dialog?.parentId
                        ? t("New Subgroup", "新建子分组")
                        : t("New Group", "新建分组")}
                  </Text>
                  <Text textRole="footnote" className="text-foreground-muted">
                    {dialog?.mode === "rename"
                      ? t("Enter a new name for this group.", "输入该分组的新名称。")
                      : dialog?.parentId && dialog.parentName
                        ? t(
                            'Create a subgroup inside "{name}".',
                            "在「{name}」下新建二级子分组。",
                          ).replace("{name}", dialog.parentName)
                        : t(
                            "Organize your Bots into groups (up to 2 levels).",
                            "使用目录分组管理你的 Bot（最多支持 2 层）。",
                          )}
                  </Text>
                </View>

                <TextInput
                  autoFocus
                  value={value}
                  onChangeText={props.onChangeText}
                  placeholder={t("Group name", "分组名称")}
                  maxLength={40}
                  returnKeyType="done"
                  onSubmitEditing={() => {
                    if (canSubmit) props.onSubmit();
                  }}
                  className="rounded-xl border border-border bg-card px-3.5 py-3 text-[15px] text-foreground"
                />

                <View className="flex-row items-center gap-2.5 pt-1">
                  <View className="flex-1">
                    <Button tone="secondary" label={t("Cancel", "取消")} onPress={props.onClose} />
                  </View>
                  <View className="flex-1">
                    <Button
                      tone="primary"
                      disabled={!canSubmit}
                      label={dialog?.mode === "rename" ? t("Save", "保存") : t("Create", "创建")}
                      onPress={props.onSubmit}
                    />
                  </View>
                </View>
              </View>
            </SafeAreaView>
          </View>
        </KeyboardAvoidingView>
      ) : null}
    </Modal>
  );
}

function MoveBotToGroupModal(props: {
  readonly targetBot: BotRosterItem | null;
  readonly currentGroupId: string | null;
  readonly level1Groups: ReadonlyArray<BotSidebarGroup>;
  readonly childGroupsByParent: ReadonlyMap<string, ReadonlyArray<BotSidebarGroup>>;
  readonly onSelectGroup: (groupId: string | null) => void;
  readonly onClose: () => void;
}) {
  const t = useBotvisMobileText();
  const { targetBot, currentGroupId, level1Groups, childGroupsByParent } = props;

  return (
    <Modal
      visible={targetBot !== null}
      transparent
      animationType="fade"
      onRequestClose={props.onClose}
    >
      {targetBot !== null ? (
        <View className="flex-1 justify-end bg-backdrop">
          <Pressable className="flex-1" onPress={props.onClose} />
          <View className="rounded-t-[26px] border-t border-border bg-sheet">
            <SafeAreaView edges={["bottom", "left", "right"]}>
              <View className="gap-2.5 px-4 pt-4 pb-4">
                <View className="gap-0.5 px-1">
                  <Text
                    textRole="headline"
                    numberOfLines={1}
                    className="font-t3-bold text-foreground"
                  >
                    {t('Move "{name}" to Group', "将「{name}」移至分组").replace(
                      "{name}",
                      targetBot?.name ?? "",
                    )}
                  </Text>
                  <Text textRole="footnote" className="text-foreground-muted">
                    {t("Choose a destination group for this Bot.", "选择该 Bot 所属的目录分组。")}
                  </Text>
                </View>

                <ScrollView
                  bounces={false}
                  style={{ maxHeight: 320 }}
                  className="overflow-hidden rounded-2xl border border-border-subtle bg-card"
                >
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => props.onSelectGroup(null)}
                    className="flex-row items-center justify-between px-4 py-3.5 active:bg-subtle"
                  >
                    <Text textRole="body" className="text-foreground-muted">
                      {t("Ungrouped", "未分组")}
                    </Text>
                    {currentGroupId === null ? (
                      <SymbolView
                        name="checkmark"
                        size={15}
                        tintColorClassName="accent-primary-text"
                      />
                    ) : null}
                  </Pressable>

                  {level1Groups.map((group) => {
                    const children = childGroupsByParent.get(group.id) ?? [];
                    return (
                      <View key={group.id}>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => props.onSelectGroup(group.id)}
                          className="flex-row items-center justify-between border-t border-border-subtle px-4 py-3.5 active:bg-subtle"
                        >
                          <View className="min-w-0 flex-1 flex-row items-center gap-2.5 pr-2">
                            <SymbolView
                              name="folder"
                              size={16}
                              tintColorClassName="accent-icon-muted"
                            />
                            <Text
                              textRole="body"
                              numberOfLines={1}
                              className="font-t3-medium text-foreground"
                            >
                              {group.name}
                            </Text>
                          </View>
                          {currentGroupId === group.id ? (
                            <SymbolView
                              name="checkmark"
                              size={15}
                              tintColorClassName="accent-primary-text"
                            />
                          ) : null}
                        </Pressable>

                        {children.map((child) => (
                          <Pressable
                            key={child.id}
                            accessibilityRole="button"
                            onPress={() => props.onSelectGroup(child.id)}
                            className="flex-row items-center justify-between border-t border-border-subtle py-3 pr-4 pl-9 active:bg-subtle"
                          >
                            <View className="min-w-0 flex-1 flex-row items-center gap-2 pr-2">
                              <SymbolView
                                name="folder"
                                size={15}
                                tintColorClassName="accent-icon-muted"
                              />
                              <Text
                                textRole="footnote"
                                numberOfLines={1}
                                className="text-foreground"
                              >
                                {child.name}
                              </Text>
                            </View>
                            {currentGroupId === child.id ? (
                              <SymbolView
                                name="checkmark"
                                size={15}
                                tintColorClassName="accent-primary-text"
                              />
                            ) : null}
                          </Pressable>
                        ))}
                      </View>
                    );
                  })}
                </ScrollView>

                <Pressable
                  accessibilityRole="button"
                  onPress={props.onClose}
                  className="items-center rounded-2xl border border-border-subtle bg-card py-3.5 active:bg-subtle"
                >
                  <Text textRole="body" className="font-t3-medium text-foreground-muted">
                    {t("Cancel", "取消")}
                  </Text>
                </Pressable>
              </View>
            </SafeAreaView>
          </View>
        </View>
      ) : null}
    </Modal>
  );
}

export function BotsTabScreen(
  props: {
    readonly sidebar?: WorkspaceListHeaderProps["sidebar"];
    readonly compact?: boolean;
    readonly active?: boolean;
    readonly currentThread?: {
      readonly environmentId: string | null;
      readonly threadId: string | null;
    } | null;
    readonly onSelectThread?: (environmentId: string, threadId: string) => void;
    readonly disableRefreshControl?: boolean;
    readonly onScrollAtTopChange?: (atTop: boolean) => void;
  } = {},
) {
  const navigation = useNavigation();
  const locale = useBotvisMobileLocale();
  const gt = useGT();
  const t = useBotvisMobileText();
  const insets = useSafeAreaInsets();
  const barOverlap = useBarOverlap();
  const scrollViewRef = useRef<ScrollViewInstance>(null);
  const workspace = useWorkspaceTabs();
  const { layout } = useAdaptiveWorkspaceLayout();
  useWorkspaceTabScrollToTop("bots", () => {
    scrollViewRef.current?.scrollTo({
      y: Platform.OS === "ios" ? -barOverlap : 0,
      animated: true,
    });
  });
  const isActive = props.active !== false;
  const selectDetail = useSelectWorkspaceDetail();
  const primaryEnv = usePrimaryBotvisEnvironment({ active: isActive });
  const snapshot = useBotvisWorkspaceSnapshotView(primaryEnv.environmentId, {
    active: isActive,
    subscribe: !props.compact,
    deferInitialFetch: !isActive,
  });
  const localReadState = useBotvisMobileLocalReadState(primaryEnv.environmentId, isActive);
  const localVisitedAtByKey = useAllMobileThreadLastVisitedAt(isActive);
  const sidebarPreferences = useBotvisMobileSidebarPreferences(primaryEnv.environmentId, isActive);
  const syncedAppearance = useBotvisMobileAppearance(primaryEnv.environmentId, isActive);
  const homeVisible = useHomeRouteVisible();
  const threadShells = useAtomValueWhileVisible(
    environmentThreadShells.threadShellsAtom,
    isActive && (props.compact || homeVisible),
  );
  const {
    openingBotId,
    openLatestOrCreateBotConversation,
    startNewBotConversation,
    openExistingConversation,
  } = useOpenBotConversation();

  const [localSearchQuery, setLocalSearchQuery] = useState("");
  const [conversationsSheetBot, setConversationsSheetBot] = useState<BotRosterItem | null>(null);
  const [actionSheetEntry, setActionSheetEntry] = useState<EnrichedBotEntry | null>(null);
  const [groupActionSheetTarget, setGroupActionSheetTarget] = useState<BotSidebarGroup | null>(
    null,
  );
  const [groupDialog, setGroupDialog] = useState<GroupDialogState | null>(null);
  const [groupNameInput, setGroupNameInput] = useState("");
  const [moveBotTarget, setMoveBotTarget] = useState<BotRosterItem | null>(null);
  const [demoModalTarget, setDemoModalTarget] = useState<{
    readonly bot: BotRosterItem;
    readonly conversationId?: string | undefined;
  } | null>(null);
  const [createBotSheetOpen, setCreateBotSheetOpen] = useState(false);
  const [editingBot, setEditingBot] = useState<BotRosterItem | null>(null);
  useEnsureBotvisProjects(primaryEnv.environmentId, createBotSheetOpen || editingBot !== null, {
    maxAgeMs: 5 * 60_000,
  });
  const createBotSheetDismiss = useAfterModalDismiss();
  const botActionSheetDismiss = useAfterModalDismiss();
  const groupActionSheetDismiss = useAfterModalDismiss();
  const conversationsSheetDismiss = useAfterModalDismiss();
  const createBotRequestVersion = useCreateBotSheetRequestVersion();
  const [handledCreateBotRequestVersion, setHandledCreateBotRequestVersion] =
    useState(createBotRequestVersion);
  const isDemoMode = isBotvisDemoEnvironmentId(primaryEnv.environmentId);
  const botLayoutMode = props.compact ? "list" : syncedAppearance.botLayout;
  const grouped = useAtomValue(
    mobilePreferencesAtom,
    (state) => AsyncResult.isSuccess(state) && state.value.showBotGroups === true,
  );
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const showGroups = !props.compact || grouped;
  const inlineSearchRef = useRef<TextInputInstance>(null);

  if (createBotRequestVersion !== handledCreateBotRequestVersion) {
    setHandledCreateBotRequestVersion(createBotRequestVersion);
    if (primaryEnv.isConnected && primaryEnv.environmentId) {
      setCreateBotSheetOpen(true);
    }
  }

  const tabsRecord = workspace?.state.tabs as
    | Partial<Record<string, { readonly query?: string }>>
    | undefined;
  const hasWorkspaceBotsTab = !props.compact && tabsRecord?.bots !== undefined;
  const searchQuery = hasWorkspaceBotsTab ? (tabsRecord?.bots?.query ?? "") : localSearchQuery;
  const setSearchQuery = (query: string) => {
    if (workspace && hasWorkspaceBotsTab) {
      workspace.dispatch({
        type: "query",
        query,
        tab: "bots" as WorkspaceSearchTab,
      });
    } else {
      setLocalSearchQuery(query);
    }
  };

  const { silentRefresh } = snapshot;

  useFocusEffect(
    useCallback(() => {
      if (!isActive || props.compact) return;
      void silentRefresh({ maxAgeMs: 15_000 });
    }, [isActive, props.compact, silentRefresh]),
  );

  const silentConversationIds = useMemo(
    () =>
      collectSilentScheduleConversationIds({
        conversations: snapshot.conversations,
        silentConversationIds: snapshot.silentConversationIds,
        occurrences: snapshot.occurrences,
      }),
    [snapshot.conversations, snapshot.occurrences, snapshot.silentConversationIds],
  );

  const currentThreadIdForEnv =
    props.currentThread?.threadId &&
    (!primaryEnv.environmentId ||
      !props.currentThread.environmentId ||
      props.currentThread.environmentId === String(primaryEnv.environmentId))
      ? props.currentThread.threadId
      : null;

  const liveConversationContext = useMemo(
    () =>
      resolveBotLiveConversationContext({
        bots: snapshot.bots,
        conversations: snapshot.conversations,
        threads: threadShells,
        environmentId: primaryEnv.environmentId,
        currentThreadId: currentThreadIdForEnv,
        silentConversationIds,
      }),
    [
      currentThreadIdForEnv,
      primaryEnv.environmentId,
      silentConversationIds,
      snapshot.bots,
      snapshot.conversations,
      threadShells,
    ],
  );

  const subscribedRunningSpecsJson = useMemo(
    () =>
      JSON.stringify(
        liveConversationContext.runningBotThreads
          .slice(0, MAX_LIVE_RUNNING_BOT_SUBSCRIPTIONS)
          .map((thread) => ({
            environmentId: thread.environmentId,
            threadId: thread.id,
            activeRunId: thread.runtime?.activeRunId ?? thread.latestRun?.runId ?? null,
          })),
      ),
    [liveConversationContext.runningBotThreads],
  );
  const [streamedPreviewState, setStreamedPreviewState] = useState<{
    readonly specsJson: string;
    readonly previews: Readonly<Record<string, string | null>>;
  }>({ specsJson: "[]", previews: {} });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to live turn projections for actively running Bots while the Bot list is visible so streaming progress updates in real time
  useEffect(() => {
    if (!isActive || subscribedRunningSpecsJson === "[]") {
      return;
    }

    const targets = JSON.parse(subscribedRunningSpecsJson) as ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly threadId: (typeof threadShells)[number]["id"];
      readonly activeRunId: string | null;
    }>;
    let disposed = false;
    let throttleTimer: ReturnType<typeof setTimeout> | null = null;
    let lastCommitMs = 0;

    const collectPreviews = (): Record<string, string | null> => {
      const next: Record<string, string | null> = {};
      for (const target of targets) {
        const projection = peekEnvironmentThreadProjection(
          appAtomRegistry,
          environmentThreads.stateAtom(target.environmentId, target.threadId),
        );
        if (!projection) continue;
        const preview = extractLiveTurnProgressPreview({
          turnItems: projection.turnItems,
          messages: projection.messages,
          activeRunId: target.activeRunId,
        });
        if (preview) {
          next[`${target.environmentId}:${target.threadId}`] = preview;
        }
      }
      return next;
    };

    const commit = () => {
      if (disposed) return;
      lastCommitMs = Date.now();
      const next = collectPreviews();
      setStreamedPreviewState((prev) => {
        if (prev.specsJson === subscribedRunningSpecsJson) {
          const prevKeys = Object.keys(prev.previews);
          const nextKeys = Object.keys(next);
          if (
            prevKeys.length === nextKeys.length &&
            nextKeys.every((key) => prev.previews[key] === next[key])
          ) {
            return prev;
          }
        }
        return { specsJson: subscribedRunningSpecsJson, previews: next };
      });
    };

    const scheduleCommit = () => {
      if (disposed) return;
      const elapsed = Date.now() - lastCommitMs;
      if (elapsed >= LIVE_RUNNING_PREVIEW_THROTTLE_MS) {
        if (throttleTimer !== null) {
          clearTimeout(throttleTimer);
          throttleTimer = null;
        }
        commit();
        return;
      }
      if (throttleTimer === null) {
        throttleTimer = setTimeout(() => {
          throttleTimer = null;
          commit();
        }, LIVE_RUNNING_PREVIEW_THROTTLE_MS - elapsed);
      }
    };

    const initialTimer = setTimeout(commit, 0);
    const unsubscribes = targets.map((target) =>
      appAtomRegistry.subscribe(
        environmentThreads.stateAtom(target.environmentId, target.threadId),
        scheduleCommit,
      ),
    );

    return () => {
      disposed = true;
      clearTimeout(initialTimer);
      if (throttleTimer !== null) {
        clearTimeout(throttleTimer);
      }
      for (const unsub of unsubscribes) {
        unsub();
      }
    };
  }, [isActive, subscribedRunningSpecsJson]);

  const streamedPreviewByThreadKey =
    isActive && streamedPreviewState.specsJson === subscribedRunningSpecsJson
      ? streamedPreviewState.previews
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh compact sidebar Bot roster on open or when an unmapped live Bot thread appears so newly started conversations map immediately
  useEffect(() => {
    if (!isActive || !primaryEnv.isConnected) return;
    if (liveConversationContext.hasUnmappedActiveBotThread) {
      void silentRefresh({ maxAgeMs: 1_500 });
      return;
    }
    if (props.compact) {
      void silentRefresh({ maxAgeMs: 4_000 });
    }
  }, [
    isActive,
    liveConversationContext.hasUnmappedActiveBotThread,
    primaryEnv.isConnected,
    props.compact,
    silentRefresh,
  ]);

  const hasAnyRunningBot =
    liveConversationContext.runningBotThreads.length > 0 ||
    snapshot.bots.some((bot) => bot.running > 0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep server-side live progress and status counts fresh while the user is actively viewing running Bots
  useEffect(() => {
    if (!isActive || !primaryEnv.isConnected || !hasAnyRunningBot) return;
    const timer = setInterval(() => {
      void silentRefresh({ maxAgeMs: ACTIVE_RUNNING_BOTS_REFRESH_INTERVAL_MS - 500 });
    }, ACTIVE_RUNNING_BOTS_REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [hasAnyRunningBot, isActive, primaryEnv.isConnected, silentRefresh]);

  const liveBotState = useMemo(() => {
    const livePreviewByThreadKey: Record<string, string | null> = streamedPreviewByThreadKey
      ? { ...streamedPreviewByThreadKey }
      : {};
    const cachedMessagePreviewByThreadKey: Record<string, CachedThreadMessagePreview | null> = {};
    for (const thread of threadShells) {
      if (primaryEnv.environmentId && thread.environmentId !== primaryEnv.environmentId) continue;
      if (thread.archivedAt !== null || thread.deletedAt !== null) continue;

      const projection = peekEnvironmentThreadProjection(
        appAtomRegistry,
        environmentThreads.stateAtom(thread.environmentId, thread.id),
      );
      if (!projection) continue;

      const threadKey = `${thread.environmentId}:${thread.id}`;
      if (isThreadStatusRunning(thread.runtime?.status) && !livePreviewByThreadKey[threadKey]) {
        const preview = extractLiveTurnProgressPreview({
          turnItems: projection.turnItems,
          messages: projection.messages,
          activeRunId: thread.runtime?.activeRunId ?? thread.latestRun?.runId ?? null,
        });
        if (preview) {
          livePreviewByThreadKey[threadKey] = preview;
        }
      }

      if (projection.turnItems.length >= thread.itemCount) {
        const cachedMessage = extractLatestThreadMessagePreviewEntry(projection.messages);
        if (cachedMessage) {
          cachedMessagePreviewByThreadKey[threadKey] = cachedMessage;
        }
      }
    }

    const mergedBots = mergeBotsWithLiveThreads({
      bots: snapshot.bots,
      conversations: snapshot.conversations,
      threads: threadShells,
      environmentId: primaryEnv.environmentId,
      livePreviewByThreadKey,
      cachedMessagePreviewByThreadKey,
      silentConversationIds,
    });

    return {
      mergedBots,
      livePreviewByThreadKey,
      cachedMessagePreviewByThreadKey,
    };
  }, [
    primaryEnv.environmentId,
    silentConversationIds,
    snapshot.bots,
    snapshot.conversations,
    streamedPreviewByThreadKey,
    threadShells,
  ]);

  const unreadCountByBotId = useMemo(
    () =>
      collectUnreadConversationCountByBotId({
        bots: liveBotState.mergedBots,
        conversations: snapshot.conversations,
        threads: primaryEnv.environmentId
          ? threadShells.filter((thread) => thread.environmentId === primaryEnv.environmentId)
          : threadShells,
        extractConversationId: extractBotConversationIdFromThread,
        localThreadVisitedAtByKey: localVisitedAtByKey,
        localBotReadState: localReadState,
        silentConversationIds,
      }),
    [
      liveBotState.mergedBots,
      localReadState,
      localVisitedAtByKey,
      primaryEnv.environmentId,
      silentConversationIds,
      snapshot.conversations,
      threadShells,
    ],
  );

  const botEntries = useMemo<EnrichedBotEntry[]>(() => {
    const convsByBot = new Map<string, Conversation[]>();
    for (const conv of snapshot.conversations) {
      if (!conv.botId || silentConversationIds.has(conv.id)) continue;
      const bucket = convsByBot.get(conv.botId);
      if (bucket) bucket.push(conv);
      else convsByBot.set(conv.botId, [conv]);
    }

    const enabledBots = filterStoreAppVersions(
      liveBotState.mergedBots.filter((bot) => bot.enabled !== false),
    );
    const enriched = enabledBots.map((bot): EnrichedBotEntry => {
      const conversations = convsByBot.get(bot.id) ?? [];
      const latestConversation = conversations[0] ?? null;
      const runningCount = bot.running;
      const waitingCount = bot.waiting;
      const unreadCount = unreadCountByBotId.get(bot.id) ?? 0;
      const rowStatus = resolveBotRowStatus(bot, { unread: unreadCount }, unreadCount > 0);
      const isUnread = rowStatus.kind === "unread";
      const isCurrent = Boolean(
        props.compact && liveConversationContext.currentThreadBotId === bot.id,
      );
      const activeConversationTitle =
        liveConversationContext.activeConversationTitleByBotId.get(bot.id) ?? null;
      const liveActivityIso = liveConversationContext.latestActivityIsoByBotId.get(bot.id) ?? null;
      const latestConvUpdatedAt = latestConversation ? latestConversation.updatedAt : null;
      const activityCandidates = [
        liveActivityIso,
        bot.lastMessageAt,
        latestConvUpdatedAt,
        bot.updatedAt,
      ]
        .filter((iso): iso is string => Boolean(iso))
        .sort((a, b) => b.localeCompare(a));
      const lastActivityIso = activityCandidates[0] ?? null;
      const previewText = resolveBotRowPreview({
        bot,
        rowStatus,
        runningCount,
        waitingCount,
        latestConversationTitle: activeConversationTitle ?? latestConversation?.title,
        localizeDescription: (raw) => localizeBuiltInBotDescription(raw ?? "", t),
        t,
      });

      return {
        bot,
        runningCount,
        waitingCount,
        isUnread,
        isCurrent,
        rowStatus,
        activeConversationTitle,
        previewText,
        lastActivityIso,
        conversations,
      };
    });

    return [...enriched].sort((a, b) => {
      const timeA = a.lastActivityIso ?? "";
      const timeB = b.lastActivityIso ?? "";
      if (timeA !== timeB) return timeB.localeCompare(timeA);
      return a.bot.name.localeCompare(b.bot.name);
    });
  }, [
    liveBotState.mergedBots,
    liveConversationContext.activeConversationTitleByBotId,
    liveConversationContext.currentThreadBotId,
    liveConversationContext.latestActivityIsoByBotId,
    props.compact,
    silentConversationIds,
    snapshot.conversations,
    t,
    unreadCountByBotId,
  ]);

  const hasCustomBots = useMemo(
    () => botEntries.some((entry) => entry.bot.id !== DEFAULT_BOT_ID),
    [botEntries],
  );
  const filteredEntries = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return botEntries.filter((entry) => {
      if (!query) return true;
      const fields = [
        entry.bot.name,
        entry.bot.role,
        entry.bot.customRoleLabel,
        entry.bot.description,
        entry.previewText,
      ];
      return fields.some(
        (field) => typeof field === "string" && field.toLowerCase().includes(query),
      );
    });
  }, [botEntries, searchQuery]);

  const devDirectory = useMobileDeveloperAppsDirectory({
    environmentId: primaryEnv.environmentId,
    isConnected: primaryEnv.isConnected,
    isActive,
    bots: liveBotState.mergedBots,
  });

  const developerBotIds = useMemo(
    () => collectDeveloperDirectoryBotIds(devDirectory.tree),
    [devDirectory.tree],
  );

  const { visibleGroups } = useMemo(
    () =>
      resolveVisibleSidebarGroupsForDeveloperDirectory({
        groups: sidebarPreferences.layout.groups,
        botGroupById: sidebarPreferences.layout.botGroupById,
        bots: botEntries.map((entry) => entry.bot),
        developerBotIds,
        pinnedBotIds: new Set(normalizePinnedBotIds(sidebarPreferences.pinnedBotIds)),
      }),
    [
      botEntries,
      developerBotIds,
      sidebarPreferences.layout.botGroupById,
      sidebarPreferences.layout.groups,
      sidebarPreferences.pinnedBotIds,
    ],
  );

  const partitioned = useMemo(() => {
    const excludeDevBots = devDirectory.tree.visible && searchQuery.trim().length === 0;
    const entriesForPartition = excludeDevBots
      ? filteredEntries.filter((entry) => !developerBotIds.has(entry.bot.id))
      : filteredEntries;
    const preferencesForPartition = excludeDevBots
      ? {
          ...sidebarPreferences,
          layout: {
            ...sidebarPreferences.layout,
            groups: visibleGroups,
          },
        }
      : sidebarPreferences;
    return partitionBotsForSidebar(entriesForPartition, preferencesForPartition, showGroups);
  }, [
    devDirectory.tree.visible,
    developerBotIds,
    filteredEntries,
    searchQuery,
    showGroups,
    sidebarPreferences,
    visibleGroups,
  ]);

  const pinnedIdSet = useMemo(
    () => new Set(normalizePinnedBotIds(sidebarPreferences.pinnedBotIds)),
    [sidebarPreferences.pinnedBotIds],
  );

  const handleTogglePin = (bot: BotRosterItem) => {
    if (!primaryEnv.environmentId || bot.id === DEFAULT_BOT_ID || developerBotIds.has(bot.id)) {
      return;
    }
    void Haptics.selectionAsync();
    updateBotvisMobileSidebarPreferences(primaryEnv.environmentId, (prev) => {
      const normalized = normalizePinnedBotIds(prev.pinnedBotIds);
      const nextPinned = normalized.includes(bot.id)
        ? normalized.filter((id) => id !== bot.id)
        : [...normalized, bot.id];
      return { pinnedBotIds: nextPinned };
    });
  };

  const handleToggleGroupCollapsed = (group: BotSidebarGroup) => {
    if (!primaryEnv.environmentId) return;
    void Haptics.selectionAsync();
    updateBotvisMobileSidebarPreferences(primaryEnv.environmentId, (prev) => ({
      layout: toggleBotGroupCollapsed(prev.layout, group.id),
    }));
  };

  const openCreateGroupModal = (parentId: string | null) => {
    const parentName = parentId
      ? sidebarPreferences.layout.groups.find((group) => group.id === parentId)?.name
      : undefined;
    setGroupNameInput("");
    setGroupDialog({
      mode: "create",
      parentId,
      ...(parentName ? { parentName } : {}),
    });
  };

  const openRenameGroupModal = (group: BotSidebarGroup) => {
    setGroupNameInput(group.name);
    setGroupDialog({
      mode: "rename",
      groupId: group.id,
      initialName: group.name,
    });
  };

  const handleSubmitGroupDialog = () => {
    if (!primaryEnv.environmentId || !groupDialog) return;
    const trimmed = groupNameInput.trim();
    if (!trimmed) return;
    void Haptics.selectionAsync();
    if (groupDialog.mode === "create") {
      updateBotvisMobileSidebarPreferences(primaryEnv.environmentId, (prev) => ({
        layout: createBotGroup(prev.layout, {
          id: createGroupId(),
          name: trimmed,
          parentId: groupDialog.parentId,
        }),
      }));
    } else {
      updateBotvisMobileSidebarPreferences(primaryEnv.environmentId, (prev) => ({
        layout: renameBotGroup(prev.layout, groupDialog.groupId, trimmed),
      }));
    }
    setGroupDialog(null);
    setGroupNameInput("");
  };

  const handleDeleteGroup = (group: BotSidebarGroup) => {
    if (!primaryEnv.environmentId) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    updateBotvisMobileSidebarPreferences(primaryEnv.environmentId, (prev) => ({
      layout: deleteBotGroup(prev.layout, group.id),
    }));
  };

  const handleMoveBotToGroup = (botId: string, targetGroupId: string | null) => {
    if (!primaryEnv.environmentId || developerBotIds.has(botId)) return;
    void Haptics.selectionAsync();
    updateBotvisMobileSidebarPreferences(primaryEnv.environmentId, (prev) => ({
      layout: moveBotToGroup(prev.layout, botId, targetGroupId),
    }));
  };

  const handleRefresh = async () => {
    void Haptics.selectionAsync();
    bumpBotvisMobileRefresh();
    await snapshot.refresh();
  };

  const navigateToThread = (environmentId: EnvironmentId, threadId: string) => {
    if (props.onSelectThread) return props.onSelectThread(String(environmentId), threadId);
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(environmentId),
        threadId,
      },
    });
  };

  const openDemoBotConversation = (bot: BotRosterItem, conversationId?: string) => {
    void Haptics.selectionAsync();
    const resolvedConversationId = conversationId ?? resolveDefaultDemoConversationId(bot.id);
    if (layout.usesSplitView) {
      setDemoChatBotId(bot.id);
      selectDetail({
        name: "DemoConversation",
        params: {
          botId: bot.id,
          conversationId: resolvedConversationId,
        },
      });
      return;
    }
    setDemoModalTarget({ bot, conversationId: resolvedConversationId });
  };

  const handleOpenLatest = async (bot: BotRosterItem) => {
    if (isDemoMode) {
      if (primaryEnv.environmentId) {
        markBotvisMobileBotReadOptimistic(primaryEnv.environmentId, bot.id, bot.lastCompletedAt);
      }
      openDemoBotConversation(bot);
      return true;
    }
    const fallbackMessage = t("Request failed", "请求失败");
    try {
      void Haptics.selectionAsync();
      const res = await openLatestOrCreateBotConversation(bot);
      if (!res) throw new Error(fallbackMessage);
      navigateToThread(res.environmentId, String(res.threadId));
      return true;
    } catch (error) {
      Dialog.alert(
        t("Could not open conversation", "无法打开对话"),
        resolveErrorMessage(error, fallbackMessage),
      );
      return false;
    }
  };

  const handleNewConversation = async (bot: BotRosterItem) => {
    if (isDemoMode) {
      const created = createDemoConversation({ botId: bot.id });
      bumpBotvisMobileRefresh();
      void snapshot.refresh();
      openDemoBotConversation(bot, created.id);
      return;
    }
    const fallbackMessage = t("Request failed", "请求失败");
    try {
      void Haptics.selectionAsync();
      const res = await startNewBotConversation(bot);
      if (res) {
        navigateToThread(res.environmentId, String(res.threadId));
      }
    } catch (error) {
      Dialog.alert(
        t("Could not start conversation", "无法新建对话"),
        resolveErrorMessage(error, fallbackMessage),
      );
    }
  };

  const handleMarkRead = (bot: BotRosterItem) => {
    const environmentId = primaryEnv.environmentId;
    if (!environmentId) return;
    void Haptics.selectionAsync();
    const botConvIds = new Set(
      snapshot.conversations.filter((conv) => conv.botId === bot.id).map((conv) => conv.id),
    );
    const botThreads = threadShells.filter((thread) => {
      if (thread.environmentId !== environmentId) return false;
      const convId = extractBotConversationIdFromThread(thread);
      return convId !== null && botConvIds.has(convId);
    });
    let latestIso: string | null = bot.lastCompletedAt ?? null;
    let latestMs = latestIso ? Date.parse(latestIso) : -Infinity;
    for (const thread of botThreads) {
      for (const candidate of [thread.latestRun?.completedAt, thread.updatedAt]) {
        if (!candidate) continue;
        const ms = Date.parse(candidate);
        if (Number.isFinite(ms) && ms > latestMs) {
          latestMs = ms;
          latestIso = candidate;
        }
      }
    }
    const readAt = markBotvisMobileBotReadOptimistic(environmentId, bot.id, latestIso);
    for (const thread of botThreads) {
      markMobileThreadVisited(thread.environmentId, String(thread.id), readAt);
    }
    if (!isDemoMode) {
      void botvisMobileApi.markBotRead(environmentId, bot.id, { readAt }).catch(() => undefined);
    }
  };

  const handleMarkUnread = (bot: BotRosterItem) => {
    if (!primaryEnv.environmentId || !bot.lastCompletedAt) return;
    void Haptics.selectionAsync();
    markBotvisMobileBotUnreadOptimistic(primaryEnv.environmentId, bot.id, bot.lastCompletedAt);
    if (!isDemoMode) {
      void botvisMobileApi
        .markBotRead(primaryEnv.environmentId, bot.id, { unread: true })
        .catch(() => undefined);
    }
  };

  const bottomClearance = Math.max(workspace?.bottomClearance ?? 0, insets.bottom + 16);
  const openEnvironments = useCallback(
    () => openSettings(navigation, "SettingsEnvironments"),
    [navigation],
  );
  const hasHost = primaryEnv.hasConnections && primaryEnv.environmentId !== null;
  const canCreateBot = primaryEnv.isConnected && primaryEnv.environmentId !== null;
  const handleOpenCreateBot = () => {
    if (!canCreateBot) return;
    void Haptics.selectionAsync();
    setEditingBot(null);
    setCreateBotSheetOpen(true);
  };

  const handleDeleteBot = (bot: BotRosterItem) => {
    if (!primaryEnv.environmentId || bot.id === DEFAULT_BOT_ID) return;
    const copy = buildBotDeleteConfirmationCopy(bot, m);
    Dialog.confirm({
      title: copy.title,
      message: formatBotDeleteConfirmationMessage(copy),
      cancelText: t("Cancel", "取消"),
      confirmText: copy.confirmLabel,
      destructive: true,
      onConfirm: () => {
        if (!primaryEnv.environmentId) return;
        void botvisMobileApi
          .deleteBot(primaryEnv.environmentId, bot.id)
          .then(() => {
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            bumpBotvisMobileRefresh();
            void snapshot.refresh();
          })
          .catch((error) => {
            Dialog.alert(
              t("Failed to delete Bot", "删除 Bot 失败"),
              resolveErrorMessage(error, t("Request failed", "请求失败")),
            );
          });
      },
    });
  };
  const isFiltered = searchQuery.trim().length > 0;

  return (
    <View className="flex-1 bg-screen">
      {props.compact ? null : Platform.OS === "android" ? (
        <AppBar
          title={t("Botvis, Bots", "Botvis, Bots")}
          titleContent={
            <BotsHeaderControls
              maxWidth={
                layout.listPaneWidth === null ? undefined : Math.max(0, layout.listPaneWidth - 112)
              }
              onOpenEnvironments={openEnvironments}
            />
          }
          menus={[
            {
              title: t("More", "更多"),
              icon: "ellipsis",
              items: [
                {
                  id: "bots-action:bot-store",
                  title: t("AI App Store", "AI 应用商店"),
                  icon: "storefront",
                  onPress: () => {
                    void Haptics.selectionAsync();
                    (navigation as any).navigate("BotStore");
                  },
                },
                ...(canCreateBot
                  ? [
                      {
                        id: "bots-action:create-bot",
                        title: t("Create Bot", "创建 Bot"),
                        icon: "plus" as const,
                        onPress: handleOpenCreateBot,
                      },
                    ]
                  : []),
                {
                  id: "bots-action:new-group",
                  title: t("New Group", "新建分组"),
                  icon: "folder.badge.plus",
                  onPress: () => openCreateGroupModal(null),
                },
                {
                  id: "bots-action:refresh",
                  title: t("Refresh", "刷新"),
                  icon: "arrow.clockwise",
                  onPress: () => void handleRefresh(),
                },
              ],
            },
          ]}
          search={{
            value: searchQuery,
            onChangeText: setSearchQuery,
            placeholder: t("Search Bots...", "搜索 Bot..."),
            accessibilityLabel: t("Search Bots", "搜索 Bot"),
          }}
        />
      ) : (
        <WorkspaceListHeader
          accessibilityLabel={t("Botvis, Bots", "Botvis, Bots")}
          tab="bots"
          sidebar={props.sidebar}
          onOpenEnvironments={openEnvironments}
          search={{
            value: searchQuery,
            onChangeText: setSearchQuery,
            placeholder: t("Search Bots...", "搜索 Bot..."),
            accessibilityLabel: t("Search Bots", "搜索 Bot"),
          }}
          filter={{
            customized: false,
            items: [
              {
                id: "bots-action:bot-store",
                title: t("AI App Store", "AI 应用商店"),
                icon: "storefront",
                onPress: () => {
                  void Haptics.selectionAsync();
                  (navigation as any).navigate("BotStore");
                },
              },
              ...(canCreateBot
                ? [
                    {
                      id: "bots-action:create-bot",
                      title: t("Create Bot", "创建 Bot"),
                      icon: "plus" as const,
                      onPress: handleOpenCreateBot,
                    },
                  ]
                : []),
              {
                id: "bots-action:new-group",
                title: t("New Group", "新建分组"),
                icon: "folder.badge.plus",
                onPress: () => openCreateGroupModal(null),
              },
              {
                id: "bots-action:refresh",
                title: t("Refresh", "刷新"),
                icon: "arrow.clockwise",
                onPress: () => void handleRefresh(),
              },
            ],
          }}
        />
      )}

      <ScreenContent surface="screen">
        <ScreenScrollView
          ref={scrollViewRef}
          bounces={!props.disableRefreshControl}
          alwaysBounceVertical={!props.disableRefreshControl}
          overScrollMode={props.disableRefreshControl ? "never" : undefined}
          contentInsetAdjustmentBehavior={props.disableRefreshControl ? "never" : "automatic"}
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="px-0 pt-0"
          contentContainerStyle={{
            flexGrow: !primaryEnv.isConnected ? 1 : 0,
            paddingBottom: bottomClearance + 12,
          }}
          onScroll={
            props.onScrollAtTopChange
              ? (event) => {
                  props.onScrollAtTopChange?.(event.nativeEvent.contentOffset.y <= 2);
                }
              : undefined
          }
          scrollEventThrottle={props.onScrollAtTopChange ? 16 : undefined}
          refreshControl={
            props.disableRefreshControl ? undefined : (
              <RefreshControl
                refreshing={snapshot.isRefreshing}
                onRefresh={() => void handleRefresh()}
              />
            )
          }
        >
          {!hasHost ? (
            <View className="grow items-center justify-center pb-6">
              <DemoFirstUseHero
                tab="bots"
                onAddEnvironment={() => openSettings(navigation, "SettingsEnvironmentNew")}
                onExploreDemo={() => enableBotvisDemoMode()}
              />
            </View>
          ) : !primaryEnv.isConnected ? (
            <HostConnectionState
              connecting={primaryEnv.isConnecting}
              host={primaryEnv.label}
              onManage={openEnvironments}
            />
          ) : (
            <>
              {isDemoMode ? (
                <DemoModeBanner
                  onConnectHost={() => openSettings(navigation, "SettingsEnvironmentNew")}
                  onExitDemo={() => disableBotvisDemoMode()}
                />
              ) : null}
              {!props.compact && !hasWorkspaceBotsTab && Platform.OS === "ios" ? (
                <View className="flex-row items-center px-3.5 py-2">
                  <SearchField
                    autoFocus={false}
                    inputRef={inlineSearchRef}
                    value={searchQuery}
                    onChangeText={setSearchQuery}
                    placeholder={t("Search Bots...", "搜索 Bot...")}
                    accessibilityLabel={t("Search Bots", "搜索 Bot")}
                    clearAccessibilityLabel={t("Clear search", "清空搜索")}
                  />
                </View>
              ) : null}

              {snapshot.isLoading && botEntries.length === 0 ? (
                <View className="items-center gap-3 py-16">
                  <AppActivityIndicator colorClassName="accent-primary" />
                  <Text textRole="footnote" className="text-foreground-muted">
                    {t("Loading Bots...", "正在加载 Bot...")}
                  </Text>
                </View>
              ) : snapshot.error && botEntries.length === 0 ? (
                <EmptyState
                  variant="plain"
                  title={t("Failed to load Bots", "加载 Bot 失败")}
                  detail={snapshot.error}
                  actionLabel={t("Retry", "重试")}
                  onAction={() => void handleRefresh()}
                />
              ) : filteredEntries.length === 0 ? (
                <EmptyState
                  variant="plain"
                  title={
                    isFiltered
                      ? t("No matching Bots", "未找到匹配的 Bot")
                      : t("No Bots yet", "暂无可用 Bot")
                  }
                  detail={
                    isFiltered
                      ? t(
                          "Clear search or filter to see all Bots.",
                          "清空搜索或筛选条件后可查看全部 Bot。",
                        )
                      : t(
                          "Create your first Bot to start collaborating across projects.",
                          "创建一个专属 Bot，即可在移动端随时发起对话与跨项目协作。",
                        )
                  }
                  actionLabel={
                    isFiltered ? t("Reset filters", "重置筛选") : t("Create Bot", "创建 Bot")
                  }
                  onAction={
                    isFiltered
                      ? () => {
                          setSearchQuery("");
                        }
                      : handleOpenCreateBot
                  }
                />
              ) : (
                <>
                  <View className="flex-row flex-wrap items-center justify-between gap-2 pr-2 pl-4 py-2">
                    {props.compact ? (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => void savePreferences({ showBotGroups: !showGroups })}
                        className="min-h-12 flex-row items-center gap-2 active:opacity-70"
                      >
                        <SymbolView
                          name={showGroups ? "line.3.horizontal" : "folder"}
                          size={16}
                          tintColorClassName="accent-icon-muted"
                        />
                        <Text textRole="footnote" className="text-foreground">
                          {showGroups ? t("Flat list", "平铺查看") : t("Show groups", "按分组查看")}
                        </Text>
                      </Pressable>
                    ) : (
                      <Text textRole="headline" className="font-t3-bold text-foreground">
                        {gt("My Bots")}
                      </Text>
                    )}
                    <View className="flex-row items-center">
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t("AI App Store", "AI 应用商店")}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          (navigation as any).navigate("BotStore");
                        }}
                        className="size-12 items-center justify-center rounded-xl active:bg-subtle"
                      >
                        <StoreShortcutIcon size={18} />
                      </Pressable>
                      {showGroups ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t("New Group", "新建分组")}
                          onPress={() => {
                            void Haptics.selectionAsync();
                            openCreateGroupModal(null);
                          }}
                          className="size-12 items-center justify-center rounded-xl active:bg-subtle"
                        >
                          <SymbolView
                            name="folder.badge.plus"
                            size={18}
                            tintColorClassName="accent-icon-muted"
                          />
                        </Pressable>
                      ) : null}
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t("Create Bot", "创建 Bot")}
                        disabled={!canCreateBot}
                        onPress={handleOpenCreateBot}
                        className={cn(
                          "size-12 items-center justify-center rounded-xl active:bg-subtle",
                          !canCreateBot && "opacity-45",
                        )}
                      >
                        <SymbolView name="plus" size={18} tintColorClassName="accent-icon" />
                      </Pressable>
                    </View>
                  </View>

                  {/* Pinned Bots: follows synced PC sidebarBotLayout (hybrid / list / cards) */}
                  {partitioned.pinnedEntries.length > 0 ? (
                    botLayoutMode === "list" || (botLayoutMode === "hybrid" && !hasCustomBots) ? (
                      <View
                        className={cn(
                          "bg-screen",
                          ((!isFiltered && devDirectory.tree.visible) ||
                            partitioned.level1Groups.length > 0 ||
                            partitioned.ungroupedEntries.length > 0) &&
                            "mb-1.5 border-b border-border-subtle",
                        )}
                      >
                        {partitioned.pinnedEntries.map((entry, index) => (
                          <BotListRow
                            key={entry.bot.id}
                            entry={entry}
                            locale={locale}
                            busy={openingBotId === entry.bot.id}
                            isPinned
                            isLast={index === partitioned.pinnedEntries.length - 1}
                            onPress={() => void handleOpenLatest(entry.bot)}
                            onLongPress={() => {
                              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                              setActionSheetEntry(entry);
                            }}
                          />
                        ))}
                      </View>
                    ) : (
                      <View
                        className={cn(
                          "px-3.5 pb-2",
                          botLayoutMode === "cards" &&
                            ((!isFiltered && devDirectory.tree.visible) ||
                              partitioned.level1Groups.length > 0 ||
                              partitioned.ungroupedEntries.length > 0) &&
                            "mb-2 border-b border-border-subtle pb-3",
                        )}
                      >
                        <View className="-mx-1 flex-row flex-wrap items-start gap-y-2">
                          {partitioned.pinnedEntries.map((entry) => (
                            <PinnedBotTile
                              key={entry.bot.id}
                              entry={entry}
                              busy={openingBotId === entry.bot.id}
                              showPinBadge={botLayoutMode === "cards"}
                              onPress={() => void handleOpenLatest(entry.bot)}
                              onLongPress={() => {
                                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                                setActionSheetEntry(entry);
                              }}
                            />
                          ))}
                        </View>
                      </View>
                    )
                  ) : null}

                  {/* Directory Groups (up to 2 levels, collapsible like PC) */}
                  {(() => {
                    const renderGroupNode = (group: BotSidebarGroup, depth: 1 | 2) => {
                      const directEntries = partitioned.botsByGroupId.get(group.id) ?? [];
                      const childGroups =
                        depth === 1 ? (partitioned.childGroupsByParent.get(group.id) ?? []) : [];
                      const subtreeEntries =
                        depth === 1
                          ? [
                              ...directEntries,
                              ...childGroups.flatMap(
                                (child) => partitioned.botsByGroupId.get(child.id) ?? [],
                              ),
                            ]
                          : directEntries;
                      const totalCount = subtreeEntries.length;
                      if (isFiltered && totalCount === 0) {
                        return null;
                      }
                      const isExpanded = isFiltered ? true : !group.collapsed;
                      const hasAttention = subtreeEntries.some(
                        (entry) => entry.rowStatus.kind === "attention",
                      );
                      const hasRunning =
                        !hasAttention &&
                        subtreeEntries.some((entry) => entry.rowStatus.kind === "running");
                      const hasWaiting =
                        !hasAttention &&
                        !hasRunning &&
                        subtreeEntries.some((entry) => entry.rowStatus.kind === "waiting");
                      const hasUnread =
                        !hasAttention &&
                        !hasRunning &&
                        !hasWaiting &&
                        subtreeEntries.some((entry) => entry.isUnread);

                      return (
                        <View key={group.id} className="bg-card">
                          <Pressable
                            accessibilityRole="button"
                            accessibilityState={{ expanded: isExpanded }}
                            onPress={() => {
                              if (!isFiltered) {
                                handleToggleGroupCollapsed(group);
                              }
                            }}
                            onLongPress={() => {
                              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                              setGroupActionSheetTarget(group);
                            }}
                            delayLongPress={320}
                            className={cn(
                              "min-h-[44px] flex-row items-center gap-2 py-2.5 active:bg-subtle/70",
                              depth === 1 ? "px-3.5" : "px-2.5",
                            )}
                          >
                            <SymbolView
                              name={isExpanded ? "chevron.down" : "chevron.right"}
                              size={12}
                              tintColorClassName="accent-icon-muted"
                            />
                            <SymbolView
                              name={isExpanded ? "folder.fill" : "folder"}
                              size={15}
                              tintColorClassName="accent-icon-muted"
                            />
                            <Text
                              textRole="footnote"
                              numberOfLines={1}
                              className={cn(
                                "min-w-0 flex-1 text-foreground-secondary",
                                depth === 1 ? "font-t3-semibold" : "font-t3-medium",
                              )}
                            >
                              {group.name}
                            </Text>
                            {!isExpanded && hasAttention ? (
                              <View className="size-1.5 rounded-full bg-adaptive-amber-700-400" />
                            ) : !isExpanded && hasRunning ? (
                              <BreathingStatusDot size={6} dotClassName="bg-adaptive-sky-600-400" />
                            ) : !isExpanded && hasWaiting ? (
                              <View className="size-1.5 rounded-full bg-foreground-tertiary" />
                            ) : !isExpanded && hasUnread ? (
                              <View className="size-1.5 rounded-full bg-adaptive-emerald-600-400" />
                            ) : null}
                            <Text
                              textRole="micro"
                              className="font-t3-medium text-foreground-tertiary"
                            >
                              {totalCount}
                            </Text>
                          </Pressable>

                          {isExpanded ? (
                            <View
                              className={cn(
                                "border-l border-border-subtle",
                                depth === 1 ? "ml-4 pl-1.5" : "ml-3 pl-1.5",
                              )}
                            >
                              {botLayoutMode === "cards" && directEntries.length > 0 ? (
                                <View className="-mx-1 flex-row flex-wrap items-start gap-y-2 px-2 py-2">
                                  {directEntries.map((entry) => (
                                    <PinnedBotTile
                                      key={entry.bot.id}
                                      entry={entry}
                                      busy={openingBotId === entry.bot.id}
                                      inGroup
                                      onPress={() => void handleOpenLatest(entry.bot)}
                                      onLongPress={() => {
                                        void Haptics.impactAsync(
                                          Haptics.ImpactFeedbackStyle.Medium,
                                        );
                                        setActionSheetEntry(entry);
                                      }}
                                    />
                                  ))}
                                </View>
                              ) : (
                                directEntries.map((entry, idx) => (
                                  <BotListRow
                                    key={entry.bot.id}
                                    entry={entry}
                                    locale={locale}
                                    busy={openingBotId === entry.bot.id}
                                    compactIndent
                                    isLast={
                                      idx === directEntries.length - 1 && childGroups.length === 0
                                    }
                                    onPress={() => void handleOpenLatest(entry.bot)}
                                    onLongPress={() => {
                                      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                                      setActionSheetEntry(entry);
                                    }}
                                  />
                                ))
                              )}
                              {childGroups.map((child) => renderGroupNode(child, 2))}
                              {directEntries.length === 0 && childGroups.length === 0 ? (
                                <View className="px-3 py-2">
                                  <Text textRole="caption" className="text-foreground-tertiary">
                                    {t(
                                      "No Bots in this group. Long-press a Bot to move it here.",
                                      "暂无 Bot，长按 Bot 可移入此分组",
                                    )}
                                  </Text>
                                </View>
                              ) : null}
                            </View>
                          ) : null}
                        </View>
                      );
                    };

                    const renderedGroups = partitioned.level1Groups
                      .map((group) => renderGroupNode(group, 1))
                      .filter(Boolean);

                    return (
                      <>
                        {!isFiltered && devDirectory.tree.visible ? (
                          <MobileDeveloperAppsDirectorySection
                            environmentId={primaryEnv.environmentId}
                            tree={devDirectory.tree}
                            onOpenBot={handleOpenLatest}
                            onRefresh={devDirectory.refresh}
                            onRefreshBots={async () => {
                              await silentRefresh({ maxAgeMs: 0 });
                            }}
                          />
                        ) : null}

                        {renderedGroups.length > 0 ? (
                          <View className="mx-3.5 mb-2 overflow-hidden rounded-[18px] border border-border-subtle">
                            {renderedGroups}
                          </View>
                        ) : null}

                        {partitioned.ungroupedEntries.length > 0 ? (
                          botLayoutMode === "cards" ? (
                            <View className="px-3.5 pt-1 pb-2">
                              <View className="-mx-1 flex-row flex-wrap items-start gap-y-2">
                                {partitioned.ungroupedEntries.map((entry) => (
                                  <PinnedBotTile
                                    key={entry.bot.id}
                                    entry={entry}
                                    busy={openingBotId === entry.bot.id}
                                    onPress={() => void handleOpenLatest(entry.bot)}
                                    onLongPress={() => {
                                      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                                      setActionSheetEntry(entry);
                                    }}
                                  />
                                ))}
                              </View>
                            </View>
                          ) : (
                            <View className="bg-screen">
                              {partitioned.ungroupedEntries.map((entry, index) => (
                                <BotListRow
                                  key={entry.bot.id}
                                  entry={entry}
                                  locale={locale}
                                  busy={openingBotId === entry.bot.id}
                                  isLast={index === partitioned.ungroupedEntries.length - 1}
                                  onPress={() => void handleOpenLatest(entry.bot)}
                                  onLongPress={() => {
                                    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                                    setActionSheetEntry(entry);
                                  }}
                                />
                              ))}
                            </View>
                          )
                        ) : null}

                        {!snapshot.isLoading && !hasCustomBots && !isFiltered ? (
                          <MobileNewUserGuide
                            environmentId={isDemoMode ? null : primaryEnv.environmentId}
                            locale={locale}
                            canCreateBot={canCreateBot}
                            onCreateBot={handleOpenCreateBot}
                            onImportProject={() =>
                              navigation.dispatch(StackActions.push("AddProject"))
                            }
                            onOpenStore={(slug) =>
                              navigation.dispatch(
                                StackActions.push("BotStore", slug ? { slug } : undefined),
                              )
                            }
                          />
                        ) : null}
                      </>
                    );
                  })()}
                </>
              )}
            </>
          )}
        </ScreenScrollView>
      </ScreenContent>

      <BotConversationsSheet
        visible={conversationsSheetBot !== null}
        botId={conversationsSheetBot?.id ?? null}
        botName={conversationsSheetBot?.name ?? ""}
        currentConversationId={null}
        environmentId={primaryEnv.environmentId}
        onClose={() => setConversationsSheetBot(null)}
        onDismiss={conversationsSheetDismiss.onDismiss}
        onSelectConversation={async (conversation) => {
          if (isDemoMode) {
            const target = conversationsSheetBot;
            setConversationsSheetBot(null);
            if (target) {
              conversationsSheetDismiss.schedule(() => {
                openDemoBotConversation(target, conversation.id);
              });
            }
            return;
          }
          const opened = await openExistingConversation(conversation).catch((error) => {
            Dialog.alert(
              t("Could not open conversation", "无法打开对话"),
              resolveErrorMessage(error, t("Request failed", "请求失败")),
            );
            return null;
          });
          if (!opened) return;
          setConversationsSheetBot(null);
          conversationsSheetDismiss.schedule(() => {
            navigateToThread(opened.environmentId, String(opened.threadId));
          });
        }}
        onNewConversation={async () => {
          const target = conversationsSheetBot;
          if (!target) return;
          if (isDemoMode) {
            const created = createDemoConversation({ botId: target.id });
            setConversationsSheetBot(null);
            bumpBotvisMobileRefresh();
            void snapshot.refresh();
            conversationsSheetDismiss.schedule(() => {
              openDemoBotConversation(target, created.id);
            });
            return;
          }
          const res = await startNewBotConversation(target).catch((error) => {
            Dialog.alert(
              t("Could not start conversation", "无法新建对话"),
              resolveErrorMessage(error, t("Request failed", "请求失败")),
            );
            return null;
          });
          if (!res) return;
          setConversationsSheetBot(null);
          conversationsSheetDismiss.schedule(() => {
            navigateToThread(res.environmentId, String(res.threadId));
          });
        }}
      />

      <DemoConversationModal
        visible={demoModalTarget !== null}
        botId={demoModalTarget?.bot.id ?? null}
        botAvatar={demoModalTarget?.bot.avatar}
        conversationId={demoModalTarget?.conversationId ?? null}
        title={demoModalTarget?.bot.name ?? "Botvis"}
        subtitle={
          demoModalTarget?.bot.customRoleLabel
            ? `${demoModalTarget.bot.customRoleLabel} · ${t("Demo Workspace", "演示空间")}`
            : undefined
        }
        onClose={() => {
          setDemoModalTarget(null);
          bumpBotvisMobileRefresh();
          void snapshot.refresh();
        }}
        onConnectHost={() => openSettings(navigation, "SettingsEnvironmentNew")}
      />

      <CreateBotSheet
        visible={createBotSheetOpen || editingBot !== null}
        environmentId={primaryEnv.environmentId}
        projects={snapshot.projects}
        groups={visibleGroups}
        editingBot={editingBot}
        hideGroupPicker={editingBot ? developerBotIds.has(editingBot.id) : false}
        initialGroupId={
          editingBot && !developerBotIds.has(editingBot.id)
            ? (sidebarPreferences.layout.botGroupById[editingBot.id] ?? null)
            : null
        }
        isDefaultBot={editingBot?.id === DEFAULT_BOT_ID}
        onClose={() => {
          setCreateBotSheetOpen(false);
          setEditingBot(null);
        }}
        onDismiss={createBotSheetDismiss.onDismiss}
        onCreated={async (createdBot, groupSelection) => {
          if (primaryEnv.environmentId && groupSelection.kind !== "none") {
            updateBotvisMobileSidebarPreferences(primaryEnv.environmentId, (prev) => {
              const nextLayout = applyCreatedBotGroupSelection(
                prev.layout,
                createdBot.id,
                groupSelection,
                createGroupId,
              );
              return nextLayout ? { layout: nextLayout } : {};
            });
          }
          setCreateBotSheetOpen(false);
          setEditingBot(null);
          bumpBotvisMobileRefresh();
          void snapshot.refresh();
          createBotSheetDismiss.schedule(() => {
            void handleOpenLatest(createdBot);
          });
        }}
        onUpdated={async (updatedBot, groupSelection) => {
          if (primaryEnv.environmentId && !developerBotIds.has(updatedBot.id)) {
            updateBotvisMobileSidebarPreferences(primaryEnv.environmentId, (prev) => {
              if (groupSelection.kind === "none") {
                return { layout: moveBotToGroup(prev.layout, updatedBot.id, null) };
              }
              const nextLayout = applyCreatedBotGroupSelection(
                prev.layout,
                updatedBot.id,
                groupSelection,
                createGroupId,
              );
              return nextLayout ? { layout: nextLayout } : {};
            });
          }
          setCreateBotSheetOpen(false);
          setEditingBot(null);
          bumpBotvisMobileRefresh();
          void snapshot.refresh();
        }}
        onDeleted={async () => {
          setCreateBotSheetOpen(false);
          setEditingBot(null);
          bumpBotvisMobileRefresh();
          void snapshot.refresh();
        }}
      />

      <BotActionSheetModal
        entry={actionSheetEntry}
        environmentId={primaryEnv.environmentId}
        isDefaultBot={actionSheetEntry?.bot.id === DEFAULT_BOT_ID}
        isDeveloperApp={actionSheetEntry ? developerBotIds.has(actionSheetEntry.bot.id) : false}
        isPinned={
          actionSheetEntry
            ? actionSheetEntry.bot.id === DEFAULT_BOT_ID ||
              (!developerBotIds.has(actionSheetEntry.bot.id) &&
                pinnedIdSet.has(actionSheetEntry.bot.id))
            : false
        }
        hasGroups={
          visibleGroups.length > 0 &&
          !(actionSheetEntry && developerBotIds.has(actionSheetEntry.bot.id))
        }
        inGroup={
          actionSheetEntry && !developerBotIds.has(actionSheetEntry.bot.id)
            ? Boolean(sidebarPreferences.layout.botGroupById[actionSheetEntry.bot.id])
            : false
        }
        onClose={() => setActionSheetEntry(null)}
        onDismiss={botActionSheetDismiss.onDismiss}
        onNewConversation={(bot) => {
          botActionSheetDismiss.schedule(() => {
            void handleNewConversation(bot);
          });
        }}
        onOpenHistory={(bot) => {
          void Haptics.selectionAsync();
          botActionSheetDismiss.schedule(() => {
            setConversationsSheetBot(bot);
          });
        }}
        onTogglePin={handleTogglePin}
        onMoveToGroup={(bot) => {
          botActionSheetDismiss.schedule(() => {
            setMoveBotTarget(bot);
          });
        }}
        onRemoveFromGroup={(bot) => handleMoveBotToGroup(bot.id, null)}
        onMarkRead={handleMarkRead}
        onMarkUnread={handleMarkUnread}
        onEditBot={(bot) => {
          botActionSheetDismiss.schedule(() => {
            setEditingBot(bot);
          });
        }}
        onDeleteBot={(bot) => {
          botActionSheetDismiss.schedule(() => {
            handleDeleteBot(bot);
          });
        }}
      />

      <GroupActionSheetModal
        group={groupActionSheetTarget}
        depth={
          groupActionSheetTarget
            ? getBotGroupDepth(sidebarPreferences.layout.groups, groupActionSheetTarget.id)
            : null
        }
        onClose={() => setGroupActionSheetTarget(null)}
        onDismiss={groupActionSheetDismiss.onDismiss}
        onNewSubgroup={(group) => {
          groupActionSheetDismiss.schedule(() => {
            openCreateGroupModal(group.id);
          });
        }}
        onRename={(group) => {
          groupActionSheetDismiss.schedule(() => {
            openRenameGroupModal(group);
          });
        }}
        onToggleCollapse={(group) => handleToggleGroupCollapsed(group)}
        onDelete={(group) => handleDeleteGroup(group)}
      />

      <GroupNameModal
        dialog={groupDialog}
        value={groupNameInput}
        onChangeText={setGroupNameInput}
        onClose={() => {
          setGroupDialog(null);
          setGroupNameInput("");
        }}
        onSubmit={handleSubmitGroupDialog}
      />

      <MoveBotToGroupModal
        targetBot={moveBotTarget}
        currentGroupId={
          moveBotTarget ? (sidebarPreferences.layout.botGroupById[moveBotTarget.id] ?? null) : null
        }
        level1Groups={partitioned.level1Groups}
        childGroupsByParent={partitioned.childGroupsByParent}
        onSelectGroup={(groupId) => {
          if (moveBotTarget) {
            handleMoveBotToGroup(moveBotTarget.id, groupId);
          }
          setMoveBotTarget(null);
        }}
        onClose={() => setMoveBotTarget(null)}
      />
    </View>
  );
}

function MobileNewUserGuide(props: {
  readonly environmentId: EnvironmentId | null;
  readonly locale: "zh" | "en";
  readonly canCreateBot: boolean;
  readonly onCreateBot: () => void;
  readonly onImportProject: () => void;
  readonly onOpenStore: (slug?: string) => void;
}) {
  const t = useBotvisMobileText();
  const [recommendedApps, setRecommendedApps] = useState<ReadonlyArray<StoreCatalogItem>>([]);
  const loadKey = props.environmentId ? `${props.environmentId}:${props.locale}` : null;
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const loadingApps = loadKey !== null && loadedKey !== loadKey;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads live Store catalog recommendations from the backend when the new-user onboarding card mounts
  useEffect(() => {
    if (!props.environmentId || !loadKey) return;
    let active = true;
    void botvisMobileApi
      .listCloudBotStoreListings(props.environmentId, { limit: 12 })
      .catch(() => null)
      .then((result) => {
        if (!active) return;
        const items = result?.items
          ? pickRecommendedStoreApps(result.items, { locale: props.locale, limit: 3 })
          : [];
        setRecommendedApps(items);
        setLoadedKey(loadKey);
      });
    return () => {
      active = false;
    };
  }, [loadKey, props.environmentId, props.locale]);

  const displayedApps = loadKey === null ? [] : recommendedApps;

  return (
    <View className="mx-4 mt-4 mb-6 gap-6">
      <View className="gap-3">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("Browse App Store", "逛逛应用商城")}
          onPress={() => props.onOpenStore()}
          className="-mb-3 min-h-12 flex-row items-center justify-between gap-2 active:opacity-70"
        >
          <Text textRole="body" className="min-w-0 flex-1 font-t3-semibold text-foreground">
            {t("Ready-to-Use Apps", "应用商城 · 开箱即用")}
          </Text>
          <View className="flex-row items-center gap-1">
            <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
              {t("All", "全部")}
            </Text>
            <SymbolView name="chevron.right" size={14} tintColorClassName="accent-icon-muted" />
          </View>
        </Pressable>
        <Text textRole="footnote" className="leading-relaxed text-foreground-muted">
          {t(
            "Install from the App Store and open to use right away.",
            "从商城下载应用，直接打开就可以用。",
          )}
        </Text>

        {loadingApps ? (
          <View className="flex-row items-center gap-2 py-2">
            <AppActivityIndicator size="small" />
            <Text textRole="caption" className="text-foreground-muted">
              {t("Loading recommended apps...", "正在加载推荐应用...")}
            </Text>
          </View>
        ) : displayedApps.length > 0 ? (
          <View className="gap-2">
            {displayedApps.map((app) => (
              <Pressable
                key={app.id}
                accessibilityRole="button"
                accessibilityLabel={app.name}
                onPress={() => props.onOpenStore(app.storeSlug)}
                style={{ minHeight: Platform.OS === "android" ? 56 : 52 }}
                className="flex-row items-center gap-3 rounded-xl bg-card p-3 active:opacity-75"
              >
                <BotvisMobileBotAvatar avatar={app.avatar} botId={app.id} size={40} />
                <View className="min-w-0 flex-1 gap-1">
                  <Text
                    textRole="footnote"
                    numberOfLines={1}
                    className="font-t3-semibold text-foreground"
                  >
                    {app.name}
                  </Text>
                  <Text textRole="footnote" numberOfLines={2} className="text-foreground-muted">
                    {app.description ||
                      app.customRoleLabel ||
                      t("Open and use right away", "直接打开就可以用")}
                  </Text>
                </View>
                <SymbolView name="chevron.right" size={14} tintColorClassName="accent-icon-muted" />
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>

      <View className="gap-3">
        <View className="gap-1">
          <Text textRole="body" className="font-t3-semibold text-foreground">
            {t("For Developers", "开发者")}
          </Text>
          <Text textRole="footnote" className="leading-relaxed text-foreground-muted">
            {t(
              "Create a custom Bot or import your own project.",
              "自己创建一个 Bot，或导入本地项目开始协作。",
            )}
          </Text>
        </View>
        <View className="flex-row gap-2">
          <Pressable
            accessibilityRole="button"
            disabled={!props.canCreateBot}
            onPress={props.onCreateBot}
            style={{ minHeight: Platform.OS === "android" ? 48 : 44 }}
            className={cn(
              "flex-1 flex-row items-center justify-center gap-2 rounded-lg bg-card px-3 active:opacity-75",
              !props.canCreateBot && "opacity-50",
            )}
          >
            <SymbolView name="plus" size={16} tintColorClassName="accent-icon" />
            <Text textRole="footnote" numberOfLines={1} className="font-t3-medium text-foreground">
              {t("Create Bot", "创建 Bot")}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={props.onImportProject}
            style={{ minHeight: Platform.OS === "android" ? 48 : 44 }}
            className="flex-1 flex-row items-center justify-center gap-2 rounded-lg bg-card px-3 active:opacity-75"
          >
            <SymbolView name="folder.badge.plus" size={16} tintColorClassName="accent-icon" />
            <Text textRole="footnote" numberOfLines={1} className="font-t3-medium text-foreground">
              {t("Import Project", "导入项目")}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}
