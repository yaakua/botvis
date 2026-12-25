import { peekEnvironmentThreadProjection } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId } from "@t3tools/contracts";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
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

import { ProjectFavicon } from "../../components/ProjectFavicon";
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
import { cn } from "../../lib/cn";
import { MOBILE_PRESS_SCALE } from "../../lib/designTokens";
import { appAtomRegistry } from "../../state/atom-registry";
import { useProjects, useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { environmentThreads } from "../../state/threads";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { WorkspaceListHeader } from "../layout/workspace/WorkspaceListHeader";
import type { WorkspaceListHeaderProps } from "../layout/workspace/WorkspaceListHeader.types";
import {
  useWorkspaceTabScrollToTop,
  useWorkspaceTabs,
} from "../layout/workspace/WorkspaceTabsContext";
import type { WorkspaceSearchTab } from "../layout/workspace/workspace-tabs-state";
import { openSettings } from "../settings/settings-navigation";
import { ActionPillButton } from "./ActionPillButton";
import { botvisMobileApi } from "./api";
import {
  buildMobileAllBotSessionsModel,
  type MobileAllBotSessionItem,
} from "./allBotSessions.logic";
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
  isBotCompletionUnread,
  isThreadStatusRunning,
  mergeBotsWithLiveThreads,
  moveBotToGroup,
  normalizePinnedBotIds,
  partitionBotsForSidebar,
  renameBotGroup,
  resolveBotRowPreview,
  resolveBotRowStatus,
  toggleBotGroupCollapsed,
  type BotRowStatus,
  type CachedThreadMessagePreview,
} from "./botsList.logic";
import { BotvisMobileBotAvatar } from "./BotvisMobileBotAvatar";
import { CreateBotSheet } from "./CreateBotSheet";
import { applyCreatedBotGroupSelection } from "./createBot.logic";
import { DemoConversationModal } from "./DemoConversationModal";
import { DemoFirstUseHero } from "./DemoFirstUseHero";
import { DemoModeBanner } from "./DemoModeBanner";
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
  formatShortClockTime,
  formatShortTime,
  localizeBuiltInBotDescription,
  useBotvisMobileLocale,
  useBotvisMobileText,
} from "./i18n";
import {
  collectMobileScheduleRuns,
  toUnifiedBotScheduleItem,
  toUnifiedProjectScheduleItem,
} from "./schedules.logic";
import {
  bumpBotvisMobileRefresh,
  markBotvisMobileBotReadOptimistic,
  markBotvisMobileBotUnreadOptimistic,
  markMobileScheduleRunRead,
  setBotvisHeaderSummary,
  setBotvisUnreadFilterOnly,
  updateBotvisMobileSidebarPreferences,
  useBotvisMobileLocalReadState,
  useBotvisMobileSidebarPreferences,
  useBotvisUnreadFilterOnly,
  useMobileScheduleRunReadState,
  useBotvisWorkspaceSnapshot,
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
  readonly needsActionCount: number;
  readonly isUnread: boolean;
  readonly rowStatus: BotRowStatus;
  readonly previewText: string;
  readonly lastActivityIso: string | null;
  readonly conversations: ReadonlyArray<Conversation>;
}

function resolveErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function createGroupId(): string {
  return `grp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

type GroupDialogState =
  | { readonly mode: "create"; readonly parentId: string | null; readonly parentName?: string }
  | { readonly mode: "rename"; readonly groupId: string; readonly initialName: string };

function BotAvatarCornerBadge(props: {
  readonly status: BotRowStatus;
  readonly variant: "row" | "pinned";
}) {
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
          props.variant === "pinned" ? "top-0.5 right-0.5" : "-top-0.5 -right-0.5",
        )}
      >
        <View
          className={cn(
            "size-2 rounded-full",
            kind === "running" ? "bg-adaptive-sky-600-400" : "bg-foreground-tertiary",
          )}
        />
      </View>
    );
  }

  if (kind === "attention") {
    if (props.variant === "pinned" && count > 0) {
      return (
        <View
          pointerEvents="none"
          className="absolute top-0 right-0 min-w-[16px] items-center justify-center rounded-full border-2 border-screen bg-amber-500 px-1"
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
          props.variant === "pinned" ? "top-0.5 right-0.5" : "-top-0.5 -right-0.5",
        )}
      />
    );
  }

  return (
    <View
      pointerEvents="none"
      className={cn(
        "absolute size-2.5 rounded-full border-2 border-screen bg-emerald-500",
        props.variant === "pinned" ? "top-0.5 right-0.5" : "-top-0.5 -right-0.5",
      )}
    />
  );
}

function BotStatusPill(props: { readonly status: BotRowStatus }) {
  const t = useBotvisMobileText();
  const { kind, count } = props.status;

  if (kind === "idle") {
    return null;
  }

  if (kind === "running") {
    return (
      <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-adaptive-sky-500-a12-a16 px-1.5 py-0.5">
        <View className="size-1.5 rounded-full bg-adaptive-sky-600-400" />
        <Text textRole="micro" className="font-t3-medium text-adaptive-sky-700-300">
          {count > 1
            ? t("{count} Running", "{count} 处理中").replace("{count}", String(count))
            : t("Running", "处理中")}
        </Text>
      </View>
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
          {count > 0
            ? t("{count} Action", "{count} 待处理").replace("{count}", String(count))
            : t("Action", "待处理")}
        </Text>
      </View>
    );
  }

  return (
    <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-adaptive-emerald-500-a12-a16 px-1.5 py-0.5">
      <View className="size-1.5 shrink-0 rounded-full bg-adaptive-emerald-600-400" />
      <Text textRole="micro" className="font-t3-medium text-adaptive-emerald-700-300">
        {t("Unread", "未读")}
      </Text>
    </View>
  );
}

function PinnedBotCompactStatus(props: { readonly status: BotRowStatus }) {
  const t = useBotvisMobileText();
  const { kind, count } = props.status;
  if (kind === "idle") {
    return (
      <Text textRole="micro" numberOfLines={1} className="text-foreground-muted">
        {t("Idle", "空闲")}
      </Text>
    );
  }

  if (kind === "running") {
    return (
      <View className="flex-row items-center justify-center gap-1">
        <View className="size-1.5 rounded-full bg-adaptive-sky-600-400" />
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
          {count > 0
            ? t("{count} pending", "{count} 待处理").replace("{count}", String(count))
            : t("Action", "待处理")}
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
  readonly onPress: () => void;
  readonly onLongPress: () => void;
}) {
  const { entry, busy } = props;
  const { bot, rowStatus } = entry;
  const isHighlighted =
    rowStatus.kind === "unread" || rowStatus.kind === "running" || rowStatus.kind === "attention";
  const pressScale = useSpringPressScale(MOBILE_PRESS_SCALE.button, busy);

  return (
    <View className="w-[23%] max-w-[96px]">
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
            "items-center gap-1.5 rounded-2xl bg-card px-1 py-2.5 active:bg-subtle/70",
            rowStatus.kind === "attention" && "bg-amber-500/[0.08]",
            busy && "opacity-60",
          )}
        >
          <View className="relative size-[44px] items-center justify-center">
            <BotvisMobileBotAvatar
              avatar={bot.avatar}
              botId={bot.id}
              size={42}
              state={rowStatus.characterState}
            />
            <BotAvatarCornerBadge status={rowStatus} variant="pinned" />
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

          <PinnedBotCompactStatus status={rowStatus} />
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
  readonly compactIndent?: boolean;
  readonly onPress: () => void;
  readonly onLongPress: () => void;
}) {
  const { entry, locale, busy, isLast, compactIndent } = props;
  const { bot, rowStatus } = entry;
  const timeLabel =
    rowStatus.kind !== "running" && entry.lastActivityIso
      ? formatRelativeTime(entry.lastActivityIso, locale)
      : null;

  const isHighlighted =
    rowStatus.kind === "unread" || rowStatus.kind === "running" || rowStatus.kind === "attention";
  const isAttention = rowStatus.kind === "attention";
  const pressScale = useSpringPressScale(MOBILE_PRESS_SCALE.row, busy);

  return (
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
          "min-h-[72px] flex-row items-center gap-3 border-b border-border-subtle py-3 active:bg-subtle/75",
          compactIndent ? "px-2.5" : "px-4",
          isLast && "border-b-0",
          isAttention && "bg-adaptive-amber-500-a12-a16",
          busy && "opacity-60",
        )}
      >
        <View className="relative shrink-0">
          <BotvisMobileBotAvatar
            avatar={bot.avatar}
            botId={bot.id}
            size={44}
            state={rowStatus.characterState}
          />
          <BotAvatarCornerBadge status={rowStatus} variant="row" />
        </View>

        <View className="min-w-0 flex-1 gap-1">
          <View className="flex-row items-center justify-between gap-2">
            <Text
              textRole="body"
              numberOfLines={1}
              className={cn(
                "min-w-0 flex-1 text-foreground",
                isHighlighted ? "font-t3-bold" : "font-t3-medium",
              )}
            >
              {bot.name}
            </Text>

            <View className="shrink-0 flex-row items-center gap-1.5">
              <BotStatusPill status={rowStatus} />
              {timeLabel ? (
                <Text textRole="micro" className="text-foreground-tertiary">
                  {timeLabel}
                </Text>
              ) : null}
            </View>
          </View>

          <Text textRole="footnote" numberOfLines={1} className="text-foreground-muted">
            {entry.previewText}
          </Text>
        </View>
      </Pressable>
    </Animated.View>
  );
}

function formatSessionCreatedLabel(iso: string | null | undefined, locale: "zh" | "en"): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const date = new Date(ms);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return formatShortClockTime(date, locale);
  }
  return formatShortTime(iso, locale);
}

function AllSessionStatusPill(props: { readonly status: MobileAllBotSessionItem["status"] }) {
  const t = useBotvisMobileText();
  const { status } = props;

  if (status === "attention") {
    return (
      <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-adaptive-amber-500-a12-a16 px-1.5 py-0.5">
        <View className="size-1.5 shrink-0 rounded-full bg-adaptive-amber-700-400" />
        <Text textRole="micro" className="font-t3-medium text-adaptive-amber-700-300">
          {t("Action", "待处理")}
        </Text>
      </View>
    );
  }
  if (status === "unread") {
    return (
      <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-adaptive-emerald-500-a12-a16 px-1.5 py-0.5">
        <View className="size-1.5 shrink-0 rounded-full bg-adaptive-emerald-600-400" />
        <Text textRole="micro" className="font-t3-medium text-adaptive-emerald-700-300">
          {t("Unread", "未读")}
        </Text>
      </View>
    );
  }
  if (status === "running") {
    return (
      <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-adaptive-sky-500-a12-a16 px-1.5 py-0.5">
        <View className="size-1.5 rounded-full bg-adaptive-sky-600-400" />
        <Text textRole="micro" className="font-t3-medium text-adaptive-sky-700-300">
          {t("Processing", "处理中")}
        </Text>
      </View>
    );
  }
  if (status === "waiting") {
    return (
      <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-subtle px-1.5 py-0.5">
        <View className="size-1.5 shrink-0 rounded-full bg-foreground-tertiary" />
        <Text textRole="micro" className="font-t3-medium text-foreground-muted">
          {t("Waiting", "等待中")}
        </Text>
      </View>
    );
  }
  return (
    <View className="shrink-0 flex-row items-center rounded-full bg-subtle px-1.5 py-0.5">
      <Text textRole="micro" className="text-foreground-tertiary">
        {t("Read", "已读")}
      </Text>
    </View>
  );
}

function InlineAllSessionRow(props: {
  readonly item: MobileAllBotSessionItem;
  readonly locale: "zh" | "en";
  readonly busy: boolean;
  readonly isLast: boolean;
  readonly onPress: () => void;
}) {
  const t = useBotvisMobileText();
  const { item, locale, busy, isLast } = props;
  const pressScale = useSpringPressScale(MOBILE_PRESS_SCALE.row, busy);
  const showSeparateTitle =
    item.title.trim().length > 0 && item.title.trim() !== item.ownerName.trim();
  const replyPreview = item.latestReplyText
    ? item.latestReplyRole === "user"
      ? `${t("You", "你")}: ${item.latestReplyText}`
      : item.latestReplyText
    : item.status === "running"
      ? t("Processing response...", "正在处理回复...")
      : item.status === "waiting"
        ? t("Waiting in queue...", "排队等待中...")
        : item.sourceKind === "project"
          ? t("Project thread · Tap to view", "项目会话 · 点击查看详情")
          : item.sourceKind === "schedule"
            ? t("Scheduled task run · Tap to inspect", "定时任务执行记录 · 点击查看详情")
            : t("No recent reply yet", "暂无最近回复");
  const createdLabel = formatSessionCreatedLabel(item.createdAt, locale);
  const replyTimeLabel = formatRelativeTime(item.latestReplyAt ?? item.lastActivityAt, locale);
  const botRowStatus = item.bot ? resolveBotRowStatus(item.bot) : null;
  const isHighlighted =
    item.status === "attention" || item.status === "unread" || item.status === "running";

  return (
    <Animated.View style={pressScale.animatedStyle}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={showSeparateTitle ? `${item.ownerName}, ${item.title}` : item.ownerName}
        accessibilityState={{ disabled: busy }}
        disabled={busy}
        onPressIn={pressScale.onPressIn}
        onPressOut={pressScale.onPressOut}
        onPress={props.onPress}
        className={cn(
          "flex-row items-start gap-2.5 border-b border-border-subtle px-3.5 py-3 active:bg-subtle/75",
          isLast && "border-b-0",
          item.status === "attention" && "bg-adaptive-amber-500-a12-a16",
          item.status === "unread" && "bg-adaptive-emerald-500-a12-a16",
          busy && "opacity-60",
        )}
      >
        <View className="relative mt-0.5 shrink-0">
          {item.bot && botRowStatus ? (
            <BotvisMobileBotAvatar
              avatar={item.bot.avatar}
              botId={item.bot.id}
              size={36}
              state={botRowStatus.characterState}
            />
          ) : item.project ? (
            <View className="size-[36px] items-center justify-center rounded-xl border border-border-subtle bg-subtle">
              <ProjectFavicon
                environmentId={item.project.environmentId}
                projectTitle={item.project.title}
                workspaceRoot={item.project.workspaceRoot}
                faviconPath={item.project.faviconPath}
                projectIcon={item.project.projectIcon}
                size={20}
              />
            </View>
          ) : (
            <View className="size-[36px] items-center justify-center rounded-xl border border-border-subtle bg-subtle">
              <SymbolView
                name={item.sourceKind === "schedule" ? "calendar.badge.clock" : "folder.fill"}
                size={18}
                tintColorClassName="accent-icon"
              />
            </View>
          )}
          {item.status !== "idle" ? (
            <BotAvatarCornerBadge
              status={{
                kind: item.status,
                count: 1,
                characterState: botRowStatus?.characterState ?? "idle",
              }}
              variant="row"
            />
          ) : null}
        </View>

        <View className="min-w-0 flex-1 gap-1">
          <View className="flex-row items-center justify-between gap-2">
            <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
              <Text
                textRole="footnote"
                numberOfLines={1}
                className={cn(
                  "shrink text-foreground",
                  showSeparateTitle && "max-w-[65%]",
                  isHighlighted ? "font-t3-bold" : "font-t3-semibold",
                )}
              >
                {item.ownerName}
              </Text>
              {showSeparateTitle ? (
                <Text
                  textRole="footnote"
                  numberOfLines={1}
                  className="min-w-0 flex-1 text-[13px] leading-snug text-foreground-secondary"
                >
                  · {item.title}
                </Text>
              ) : null}
            </View>
            <AllSessionStatusPill status={item.status} />
          </View>

          <View className="flex-row items-center gap-1">
            <Text
              textRole="footnote"
              numberOfLines={2}
              className={cn(
                "min-w-0 flex-1 text-[13px]",
                item.status === "running"
                  ? "text-adaptive-sky-700-300"
                  : item.status === "attention"
                    ? "text-adaptive-amber-700-300"
                    : item.status === "unread"
                      ? "text-foreground-secondary"
                      : "text-foreground-muted",
              )}
            >
              {replyPreview}
            </Text>
          </View>

          <View className="flex-row flex-wrap items-center gap-x-2.5 gap-y-0.5">
            {createdLabel ? (
              <Text textRole="micro" className="text-[11px] text-foreground-tertiary">
                {t("Created {time}", "创建于 {time}").replace("{time}", createdLabel)}
              </Text>
            ) : null}
            <Text textRole="micro" className="text-[11px] text-foreground-tertiary">
              {t("Activity {time}", "最近动态 {time}").replace("{time}", replyTimeLabel)}
            </Text>
            {item.sourceKind === "project" ? (
              <Text textRole="micro" className="text-[10.5px] font-t3-medium text-foreground-muted">
                {t("Project", "项目")}
              </Text>
            ) : item.isScheduled || item.sourceKind === "schedule" ? (
              <Text textRole="micro" className="text-[10.5px] font-t3-medium text-foreground-muted">
                {t("Scheduled", "定时")}
              </Text>
            ) : null}
          </View>
        </View>
      </Pressable>
    </Animated.View>
  );
}

function BotActionSheetModal(props: {
  readonly entry: EnrichedBotEntry | null;
  readonly isPinned: boolean;
  readonly isDefaultBot: boolean;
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
}) {
  const t = useBotvisMobileText();
  const entry = props.entry;
  const bot = entry?.bot ?? null;
  const canMarkRead = Boolean(entry?.isUnread);
  const canMarkUnread = Boolean(
    entry &&
    !entry.isUnread &&
    entry.rowStatus.kind !== "running" &&
    entry.rowStatus.kind !== "waiting" &&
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
                      />
                      <View className="min-w-0 flex-1">
                        <Text
                          textRole="body"
                          numberOfLines={1}
                          className="font-t3-bold text-foreground"
                        >
                          {bot.name}
                        </Text>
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

                      {!props.isDefaultBot ? (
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

                      {!props.isPinned && props.hasGroups ? (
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

                      {!props.isPinned && props.inGroup ? (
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
                            tintColorClassName="accent-sky-500"
                          />
                          <Text textRole="body" className="font-t3-medium text-foreground">
                            {t("Mark as Unread", "标为未读")}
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
  } = {},
) {
  const navigation = useNavigation();
  const locale = useBotvisMobileLocale();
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
  const selectDetail = useSelectWorkspaceDetail();
  const selectTab = useSelectWorkspaceTab();
  const primaryEnv = usePrimaryBotvisEnvironment();
  const snapshot = useBotvisWorkspaceSnapshot(primaryEnv.environmentId);
  const localReadState = useBotvisMobileLocalReadState(primaryEnv.environmentId);
  const localRunReadState = useMobileScheduleRunReadState(primaryEnv.environmentId);
  const sidebarPreferences = useBotvisMobileSidebarPreferences(primaryEnv.environmentId);
  const unreadFilterOnly = useBotvisUnreadFilterOnly();
  const projects = useProjects();
  const threadShells = useThreadShells();
  const hostTasksQuery = useEnvironmentQuery(
    primaryEnv.environmentId
      ? serverEnvironment.scheduledTasksLive({ environmentId: primaryEnv.environmentId, input: {} })
      : null,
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
  useEnsureBotvisProjects(primaryEnv.environmentId, createBotSheetOpen, { maxAgeMs: 5 * 60_000 });
  const createBotSheetDismiss = useAfterModalDismiss();
  const botActionSheetDismiss = useAfterModalDismiss();
  const groupActionSheetDismiss = useAfterModalDismiss();
  const conversationsSheetDismiss = useAfterModalDismiss();
  const [allSessionsExpanded, setAllSessionsExpanded] = useState(false);
  const [openingSessionId, setOpeningSessionId] = useState<string | null>(null);
  const createBotRequestVersion = useCreateBotSheetRequestVersion();
  const [handledCreateBotRequestVersion, setHandledCreateBotRequestVersion] =
    useState(createBotRequestVersion);
  const isDemoMode = isBotvisDemoEnvironmentId(primaryEnv.environmentId);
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
  const hasWorkspaceBotsTab = tabsRecord?.bots !== undefined;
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
      void silentRefresh({ maxAgeMs: 15_000 });
    }, [silentRefresh]),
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

  const liveBotState = useMemo(() => {
    const livePreviewByThreadKey: Record<string, string | null> = {};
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
      if (isThreadStatusRunning(thread.runtime?.status)) {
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
    threadShells,
  ]);

  const botEntries = useMemo<EnrichedBotEntry[]>(() => {
    const convsByBot = new Map<string, Conversation[]>();
    for (const conv of snapshot.conversations) {
      if (!conv.botId || silentConversationIds.has(conv.id)) continue;
      const bucket = convsByBot.get(conv.botId);
      if (bucket) bucket.push(conv);
      else convsByBot.set(conv.botId, [conv]);
    }

    const enabledBots = liveBotState.mergedBots.filter((bot) => bot.enabled !== false);
    const enriched = enabledBots.map((bot): EnrichedBotEntry => {
      const conversations = convsByBot.get(bot.id) ?? [];
      const latestConversation = conversations[0] ?? null;
      const runningCount = bot.running;
      const waitingCount = bot.waiting;
      const needsActionCount = bot.needsAction + bot.approvals;
      const completionUnread = isBotCompletionUnread(bot, localReadState[bot.id]);
      const rowStatus = resolveBotRowStatus(bot, undefined, completionUnread);
      const isUnread = rowStatus.kind === "unread";
      const latestConvUpdatedAt = latestConversation ? latestConversation.updatedAt : null;
      const activityCandidates = [bot.lastMessageAt, latestConvUpdatedAt, bot.updatedAt]
        .filter((iso): iso is string => Boolean(iso))
        .sort((a, b) => b.localeCompare(a));
      const lastActivityIso = activityCandidates[0] ?? null;
      const previewText = resolveBotRowPreview({
        bot,
        rowStatus,
        runningCount,
        waitingCount,
        latestConversationTitle: latestConversation?.title,
        localizeDescription: (raw) => localizeBuiltInBotDescription(raw ?? "", t),
        t,
      });

      return {
        bot,
        runningCount,
        waitingCount,
        needsActionCount,
        isUnread,
        rowStatus,
        previewText,
        lastActivityIso,
        conversations,
      };
    });

    const priorityRank = (entry: EnrichedBotEntry): number => {
      switch (entry.rowStatus.kind) {
        case "running":
          return 4;
        case "attention":
          return 3;
        case "unread":
          return 2;
        case "waiting":
          return 1;
        case "idle":
          return 0;
      }
    };

    return [...enriched].sort((a, b) => {
      const rankDiff = priorityRank(b) - priorityRank(a);
      if (rankDiff !== 0) return rankDiff;
      const timeA = a.lastActivityIso ?? "";
      const timeB = b.lastActivityIso ?? "";
      if (timeA !== timeB) return timeB.localeCompare(timeA);
      return a.bot.name.localeCompare(b.bot.name);
    });
  }, [liveBotState.mergedBots, localReadState, silentConversationIds, snapshot.conversations, t]);

  const mobileScheduleRuns = useMemo(() => {
    const envId = primaryEnv.environmentId;
    if (!envId) return [];
    const botNameById = new Map(liveBotState.mergedBots.map((bot) => [bot.id, bot.name] as const));
    const botAvatarById = new Map(
      liveBotState.mergedBots.map((bot) => [bot.id, bot.avatar ?? null] as const),
    );
    const projectNameById = new Map(
      projects
        .filter((project) => project.environmentId === envId)
        .map((project) => [String(project.id), project.title] as const),
    );
    const unifiedSchedules = [
      ...snapshot.schedules.map((schedule) =>
        toUnifiedBotScheduleItem({
          environmentId: envId,
          schedule,
          botName: (schedule.botId && botNameById.get(schedule.botId)) || "Bot",
        }),
      ),
      ...(hostTasksQuery.data?.tasks ?? []).map((task) =>
        toUnifiedProjectScheduleItem({
          environmentId: envId,
          task,
          projectName: projectNameById.get(String(task.projectId)) ?? String(task.projectId),
          timezone: null,
        }),
      ),
    ];
    return collectMobileScheduleRuns({
      environmentId: envId,
      schedules: unifiedSchedules,
      occurrences: snapshot.occurrences,
      botAvatarById,
      conversationIds: new Set(snapshot.conversations.map((conv) => conv.id)),
      threads: threadShells.filter((thread) => thread.environmentId === envId),
    });
  }, [
    hostTasksQuery.data?.tasks,
    liveBotState.mergedBots,
    primaryEnv.environmentId,
    projects,
    snapshot.conversations,
    snapshot.occurrences,
    snapshot.schedules,
    threadShells,
  ]);

  const allSessionsModel = useMemo(
    () =>
      buildMobileAllBotSessionsModel({
        bots: liveBotState.mergedBots,
        conversations: snapshot.conversations,
        threads: threadShells,
        projects,
        scheduleRuns: mobileScheduleRuns,
        localRunReadState,
        environmentId: primaryEnv.environmentId,
        livePreviewByThreadKey: liveBotState.livePreviewByThreadKey,
        cachedMessagePreviewByThreadKey: liveBotState.cachedMessagePreviewByThreadKey,
        localBotReadState: localReadState,
        silentConversationIds,
        searchQuery,
        unreadOnly: unreadFilterOnly,
      }),
    [
      liveBotState.cachedMessagePreviewByThreadKey,
      liveBotState.livePreviewByThreadKey,
      liveBotState.mergedBots,
      localReadState,
      localRunReadState,
      mobileScheduleRuns,
      primaryEnv.environmentId,
      projects,
      searchQuery,
      silentConversationIds,
      snapshot.conversations,
      threadShells,
      unreadFilterOnly,
    ],
  );

  const totalRunningCount = useMemo(
    () => botEntries.filter((entry) => entry.rowStatus.kind === "running").length,
    [botEntries],
  );
  const totalUnreadCount = useMemo(
    () => botEntries.filter((entry) => entry.isUnread).length,
    [botEntries],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish live Bots summary to shared header store for BotsHeaderControls
  useEffect(() => {
    setBotvisHeaderSummary({
      unreadCount: totalUnreadCount,
      runningCount: totalRunningCount,
      totalCount: botEntries.length,
    });
    if (totalUnreadCount === 0 && unreadFilterOnly) {
      setBotvisUnreadFilterOnly(false);
    }
  }, [botEntries.length, totalRunningCount, totalUnreadCount, unreadFilterOnly]);

  const filteredEntries = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return botEntries.filter((entry) => {
      if (unreadFilterOnly && !entry.isUnread) {
        return false;
      }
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
  }, [botEntries, searchQuery, unreadFilterOnly]);

  const partitioned = useMemo(
    () => partitionBotsForSidebar(filteredEntries, sidebarPreferences),
    [filteredEntries, sidebarPreferences],
  );

  const pinnedIdSet = useMemo(
    () => new Set(normalizePinnedBotIds(sidebarPreferences.pinnedBotIds)),
    [sidebarPreferences.pinnedBotIds],
  );

  const handleTogglePin = (bot: BotRosterItem) => {
    if (!primaryEnv.environmentId || bot.id === DEFAULT_BOT_ID) return;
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
    if (!primaryEnv.environmentId) return;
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
      openDemoBotConversation(bot);
      return;
    }
    const fallbackMessage = t("Request failed", "请求失败");
    try {
      void Haptics.selectionAsync();
      const res = await openLatestOrCreateBotConversation(bot);
      if (res) {
        navigateToThread(res.environmentId, String(res.threadId));
      }
    } catch (error) {
      Dialog.alert(
        t("Could not open conversation", "无法打开对话"),
        resolveErrorMessage(error, fallbackMessage),
      );
    }
  };

  const resolveSessionNavigationTarget = async (
    item: MobileAllBotSessionItem,
  ): Promise<{ readonly environmentId: EnvironmentId; readonly threadId: string } | null> => {
    if (item.conversation) {
      const opened = await openExistingConversation(item.conversation);
      return opened
        ? { environmentId: opened.environmentId, threadId: String(opened.threadId) }
        : null;
    }
    if (item.thread) {
      return { environmentId: item.thread.environmentId, threadId: String(item.thread.id) };
    }
    if (item.scheduleRun) {
      const run = item.scheduleRun;
      if (run.threadId) {
        return { environmentId: run.environmentId, threadId: String(run.threadId) };
      }
      if (run.occurrenceId) {
        const ensured = await botvisMobileApi.ensureScheduleOccurrenceSession(
          run.environmentId,
          run.occurrenceId,
        );
        const opened = await openExistingConversation(ensured.conversation);
        return opened
          ? { environmentId: opened.environmentId, threadId: String(opened.threadId) }
          : null;
      }
      if (item.bot) {
        const res = await openLatestOrCreateBotConversation(item.bot);
        return res ? { environmentId: res.environmentId, threadId: String(res.threadId) } : null;
      }
    }
    return null;
  };

  const handleOpenSessionItem = async (item: MobileAllBotSessionItem) => {
    if (isDemoMode) {
      const fallbackBot = item.bot ?? snapshot.bots[0] ?? null;
      if (fallbackBot) {
        openDemoBotConversation(fallbackBot, item.conversationId ?? undefined);
      }
      return;
    }
    if (openingSessionId !== null) return;
    const fallbackMessage = t("Request failed", "请求失败");
    const isScheduleSession = item.sourceKind === "schedule" || item.isScheduled;
    if (item.scheduleRun) {
      markMobileScheduleRunRead(item.scheduleRun);
    }
    setOpeningSessionId(item.id);
    try {
      void Haptics.selectionAsync();
      const target = await resolveSessionNavigationTarget(item);
      if (target) {
        if (isScheduleSession) {
          selectTab("schedules");
        } else if (item.sourceKind === "project") {
          selectTab("projects");
        }
        navigateToThread(target.environmentId, target.threadId);
      }
    } catch (error) {
      Dialog.alert(
        t("Could not open conversation", "无法打开对话"),
        resolveErrorMessage(error, fallbackMessage),
      );
    }
    setOpeningSessionId(null);
  };

  const handleViewMoreSessions = () => {
    void Haptics.selectionAsync();
    selectTab("threads");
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
    if (!primaryEnv.environmentId) return;
    void Haptics.selectionAsync();
    const readAt = markBotvisMobileBotReadOptimistic(
      primaryEnv.environmentId,
      bot.id,
      bot.lastCompletedAt,
    );
    void botvisMobileApi
      .markBotRead(primaryEnv.environmentId, bot.id, { readAt })
      .catch(() => undefined);
  };

  const handleMarkUnread = (bot: BotRosterItem) => {
    if (!primaryEnv.environmentId || !bot.lastCompletedAt) return;
    void Haptics.selectionAsync();
    markBotvisMobileBotUnreadOptimistic(primaryEnv.environmentId, bot.id, bot.lastCompletedAt);
    void botvisMobileApi
      .markBotRead(primaryEnv.environmentId, bot.id, { unread: true })
      .catch(() => undefined);
  };

  const bottomClearance = Math.max(workspace?.bottomClearance ?? 0, insets.bottom + 16);
  const openEnvironments = () => openSettings(navigation, "SettingsEnvironments");
  const hasHost = primaryEnv.hasConnections && primaryEnv.environmentId !== null;
  const canCreateBot = primaryEnv.isConnected && primaryEnv.environmentId !== null;
  const handleOpenCreateBot = () => {
    if (!canCreateBot) return;
    void Haptics.selectionAsync();
    setCreateBotSheetOpen(true);
  };
  const isFiltered = searchQuery.trim().length > 0 || unreadFilterOnly;

  return (
    <View className="flex-1 bg-screen">
      {Platform.OS === "android" ? (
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
          actions={
            canCreateBot
              ? [
                  {
                    accessibilityLabel: t("Create Bot", "创建 Bot"),
                    icon: "plus",
                    onPress: handleOpenCreateBot,
                  },
                ]
              : undefined
          }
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
            customized: unreadFilterOnly,
            items: [
              {
                id: "bots-filter:all",
                title: t("All Bots", "全部 Bot"),
                selected: !unreadFilterOnly,
                onPress: () => setBotvisUnreadFilterOnly(false),
              },
              {
                id: "bots-filter:unread",
                title: t("Unread only", "仅看未读"),
                selected: unreadFilterOnly,
                onPress: () => setBotvisUnreadFilterOnly(true),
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
          alwaysBounceVertical
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="px-0 pt-0"
          contentContainerStyle={{
            flexGrow: !primaryEnv.isConnected ? 1 : 0,
            paddingBottom: bottomClearance + 12,
          }}
          refreshControl={
            <RefreshControl
              refreshing={snapshot.isRefreshing}
              onRefresh={() => void handleRefresh()}
            />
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
              {!hasWorkspaceBotsTab && Platform.OS === "ios" ? (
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
              ) : filteredEntries.length === 0 && allSessionsModel.items.length === 0 ? (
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
                          setBotvisUnreadFilterOnly(false);
                        }
                      : handleOpenCreateBot
                  }
                />
              ) : (
                <>
                  <View className="flex-row flex-wrap items-center justify-between gap-2 px-4 py-3.5">
                    <View className="gap-0.5">
                      <Text textRole="headline" className="font-t3-bold text-foreground">
                        {t("Bots · {count}", "机器人 · {count}").replace(
                          "{count}",
                          String(filteredEntries.length),
                        )}
                      </Text>
                      <Text textRole="caption" className="text-foreground-tertiary">
                        {totalRunningCount > 0
                          ? t("Running {count}", "处理中 {count}").replace(
                              "{count}",
                              String(totalRunningCount),
                            )
                          : totalUnreadCount === 0
                            ? t("All read", "全部已读")
                            : unreadFilterOnly
                              ? t("Unread only", "仅看未读")
                              : t("{count} unread", "未读 {count}").replace(
                                  "{count}",
                                  String(totalUnreadCount),
                                )}
                      </Text>
                    </View>
                    <View className="flex-row items-center gap-1.5">
                      <ActionPillButton
                        icon="folder.badge.plus"
                        accessibilityLabel={t("New Group", "新建分组")}
                        label={t("Group", "分组")}
                        onPress={() => openCreateGroupModal(null)}
                      />
                      <ActionPillButton
                        tone="primary"
                        icon="plus"
                        accessibilityLabel={t("Create Bot", "创建 Bot")}
                        label={t("New Bot", "新建 Bot")}
                        disabled={!canCreateBot}
                        onPress={handleOpenCreateBot}
                        haptics={false}
                      />
                    </View>
                  </View>

                  {/* Standalone top "All Sessions" menu & inline list (Bots + Projects + Scheduled Tasks) */}
                  {allSessionsModel.items.length > 0 ? (
                    <View className="mx-3.5 mb-3 overflow-hidden rounded-[18px] border border-border-subtle bg-card">
                      <View className="min-h-[48px] flex-row items-center justify-between px-3.5 py-2.5">
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ expanded: allSessionsExpanded }}
                          hitSlop={6}
                          onPress={() => {
                            void Haptics.selectionAsync();
                            setAllSessionsExpanded((prev) => !prev);
                          }}
                          className="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5 active:opacity-75"
                        >
                          <SymbolView
                            name={allSessionsExpanded ? "chevron.down" : "chevron.right"}
                            size={11}
                            tintColorClassName="accent-icon-muted"
                          />
                          <SymbolView
                            name="bubble.left.and.bubble.right"
                            size={16}
                            tintColorClassName="accent-primary-text"
                          />
                          <Text textRole="footnote" className="font-t3-semibold text-foreground">
                            {t("All Sessions", "全部会话")}
                          </Text>
                          {allSessionsModel.attentionCount > 0 ? (
                            <View className="flex-row items-center gap-1 rounded-full bg-adaptive-amber-500-a12-a16 px-1.5 py-0.5">
                              <View className="size-1.5 rounded-full bg-adaptive-amber-700-400" />
                              <Text
                                textRole="micro"
                                className="font-t3-medium text-adaptive-amber-700-300"
                              >
                                {t("{count} action", "{count} 待处理").replace(
                                  "{count}",
                                  String(allSessionsModel.attentionCount),
                                )}
                              </Text>
                            </View>
                          ) : null}
                          {allSessionsModel.unreadOnlyCount > 0 ? (
                            <View className="flex-row items-center gap-1 rounded-full bg-adaptive-emerald-500-a12-a16 px-1.5 py-0.5">
                              <View className="size-1.5 rounded-full bg-adaptive-emerald-600-400" />
                              <Text
                                textRole="micro"
                                className="font-t3-medium text-adaptive-emerald-700-300"
                              >
                                {t("{count} unread", "{count} 未读").replace(
                                  "{count}",
                                  String(allSessionsModel.unreadOnlyCount),
                                )}
                              </Text>
                            </View>
                          ) : null}
                          {allSessionsModel.attentionCount === 0 &&
                          allSessionsModel.unreadOnlyCount === 0 &&
                          allSessionsModel.totalProcessingCount > 0 ? (
                            <View className="flex-row items-center gap-1 rounded-full bg-adaptive-sky-500-a12-a16 px-1.5 py-0.5">
                              <View className="size-1.5 rounded-full bg-adaptive-sky-600-400" />
                              <Text
                                textRole="micro"
                                className="font-t3-medium text-adaptive-sky-700-300"
                              >
                                {t("{count} active", "{count} 处理中").replace(
                                  "{count}",
                                  String(allSessionsModel.totalProcessingCount),
                                )}
                              </Text>
                            </View>
                          ) : null}
                          {allSessionsModel.totalUnreadCount === 0 &&
                          allSessionsModel.totalProcessingCount === 0 ? (
                            <Text textRole="micro" className="text-foreground-tertiary">
                              {allSessionsModel.items.length}
                            </Text>
                          ) : null}
                        </Pressable>

                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t(
                            "View all tasks and sessions",
                            "查看更多会话与任务",
                          )}
                          hitSlop={6}
                          onPress={handleViewMoreSessions}
                          className="shrink-0 flex-row items-center gap-0.5 pl-2 active:opacity-70"
                        >
                          <Text textRole="micro" className="font-t3-medium text-foreground-muted">
                            {t("View More", "查看更多")}
                          </Text>
                          <SymbolView
                            name="chevron.right"
                            size={10}
                            tintColorClassName="accent-icon-muted"
                          />
                        </Pressable>
                      </View>

                      {allSessionsExpanded ? (
                        <View className="border-t border-border-subtle bg-screen">
                          {allSessionsModel.items.map((item, idx) => (
                            <InlineAllSessionRow
                              key={item.id}
                              item={item}
                              locale={locale}
                              busy={openingSessionId === item.id}
                              isLast={
                                idx === allSessionsModel.items.length - 1 &&
                                allSessionsModel.hiddenReadCount === 0
                              }
                              onPress={() => void handleOpenSessionItem(item)}
                            />
                          ))}
                          {allSessionsModel.hiddenReadCount > 0 ? (
                            <Pressable
                              accessibilityRole="button"
                              onPress={handleViewMoreSessions}
                              className="flex-row items-center justify-between px-3.5 py-2 active:bg-subtle/60"
                            >
                              <Text textRole="micro" className="text-foreground-tertiary">
                                {t(
                                  "{count} older read sessions hidden",
                                  "已默认隐藏其余 {count} 条较早的已读会话",
                                ).replace("{count}", String(allSessionsModel.hiddenReadCount))}
                              </Text>
                              <Text
                                textRole="micro"
                                className="font-t3-medium text-foreground-muted"
                              >
                                {t("View More", "查看更多")}
                              </Text>
                            </Pressable>
                          ) : null}
                        </View>
                      ) : null}
                    </View>
                  ) : null}

                  {/* Compact Pinned Bots Grid */}
                  {partitioned.pinnedEntries.length > 0 ? (
                    <View className="px-3.5 pb-2">
                      <View className="flex-row flex-wrap items-start gap-x-[2.5%] gap-y-2">
                        {partitioned.pinnedEntries.map((entry) => (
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
                      const hasRunning = subtreeEntries.some(
                        (entry) => entry.rowStatus.kind === "running",
                      );
                      const hasWaiting =
                        !hasRunning &&
                        subtreeEntries.some((entry) => entry.rowStatus.kind === "waiting");
                      const hasAttention =
                        !hasRunning &&
                        !hasWaiting &&
                        subtreeEntries.some((entry) => entry.rowStatus.kind === "attention");
                      const hasUnread =
                        !hasRunning &&
                        !hasWaiting &&
                        !hasAttention &&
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
                            {!isExpanded && hasRunning ? (
                              <View className="size-1.5 rounded-full bg-adaptive-emerald-600-400" />
                            ) : !isExpanded && hasWaiting ? (
                              <View className="size-1.5 rounded-full bg-adaptive-amber-700-400" />
                            ) : !isExpanded && hasAttention ? (
                              <View className="size-1.5 rounded-full bg-[#e54826]" />
                            ) : !isExpanded && hasUnread ? (
                              <View className="size-1.5 rounded-full bg-sky-500" />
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
                              {directEntries.map((entry, idx) => (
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
                              ))}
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
                        {renderedGroups.length > 0 ? (
                          <View className="mx-3.5 mb-2 overflow-hidden rounded-[18px] border border-border-subtle">
                            {renderedGroups}
                          </View>
                        ) : null}

                        {partitioned.ungroupedEntries.length > 0 ? (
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
        visible={createBotSheetOpen}
        environmentId={primaryEnv.environmentId}
        projects={snapshot.projects}
        groups={sidebarPreferences.layout.groups}
        onClose={() => setCreateBotSheetOpen(false)}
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
          bumpBotvisMobileRefresh();
          void snapshot.refresh();
          createBotSheetDismiss.schedule(() => {
            void handleOpenLatest(createdBot);
          });
        }}
      />

      <BotActionSheetModal
        entry={actionSheetEntry}
        isDefaultBot={actionSheetEntry?.bot.id === DEFAULT_BOT_ID}
        isPinned={
          actionSheetEntry
            ? actionSheetEntry.bot.id === DEFAULT_BOT_ID || pinnedIdSet.has(actionSheetEntry.bot.id)
            : false
        }
        hasGroups={sidebarPreferences.layout.groups.length > 0}
        inGroup={
          actionSheetEntry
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
