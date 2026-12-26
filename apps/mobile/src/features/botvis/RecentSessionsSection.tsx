import * as Haptics from "expo-haptics";
import { useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import Animated from "react-native-reanimated";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useSpringPressScale } from "../../components/ui/MotionPrimitives";
import { cn } from "../../lib/cn";
import { MOBILE_PRESS_SCALE } from "../../lib/designTokens";
import {
  MOBILE_ALL_SESSIONS_READ_LIMIT,
  resolveMobileRecentSessionRows,
  resolveMobileRecentSessionsHeaderStatus,
  type MobileAllBotSessionItem,
  type MobileAllBotSessionsModel,
  type MobileAllSessionSourceKind,
} from "./allBotSessions.logic";
import { resolveBotRowStatus, type BotRowStatus } from "./botsList.logic";
import { BotvisMobileBotAvatar } from "./BotvisMobileBotAvatar";
import {
  formatRelativeTime,
  formatShortClockTime,
  formatShortTime,
  useBotvisMobileText,
} from "./i18n";

type SourceFilter = "all" | MobileAllSessionSourceKind;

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

function SessionStatusPill(props: { readonly status: MobileAllBotSessionItem["status"] }) {
  const t = useBotvisMobileText();
  const { status } = props;

  if (status === "attention") {
    return (
      <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-adaptive-amber-500-a12-a16 px-1.5 py-0.5">
        <View className="size-1.5 shrink-0 rounded-full bg-adaptive-amber-700-400" />
        <Text textRole="micro" className="font-t3-medium text-adaptive-amber-700-300">
          {t("Needs action", "待处理")}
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
          {t("Running", "处理中")}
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

function HeaderStatusPill(props: { readonly status: BotRowStatus }) {
  const t = useBotvisMobileText();
  const { kind, count } = props.status;

  if (kind === "idle" || count <= 0) return null;

  if (kind === "attention") {
    return (
      <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-adaptive-amber-500-a12-a16 px-2 py-0.5">
        <View className="size-1.5 shrink-0 rounded-full bg-adaptive-amber-700-400" />
        <Text textRole="micro" className="font-t3-semibold text-adaptive-amber-700-300">
          {t("{count} action", "{count} 待处理").replace("{count}", String(count))}
        </Text>
      </View>
    );
  }

  if (kind === "unread") {
    return (
      <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-adaptive-emerald-500-a12-a16 px-2 py-0.5">
        <View className="size-1.5 shrink-0 rounded-full bg-adaptive-emerald-600-400" />
        <Text textRole="micro" className="font-t3-semibold text-adaptive-emerald-700-300">
          {t("{count} unread", "{count} 未读").replace("{count}", String(count))}
        </Text>
      </View>
    );
  }

  if (kind === "running") {
    return (
      <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-adaptive-sky-500-a12-a16 px-2 py-0.5">
        <View className="size-1.5 shrink-0 rounded-full bg-adaptive-sky-600-400" />
        <Text textRole="micro" className="font-t3-semibold text-adaptive-sky-700-300">
          {t("{count} running", "{count} 处理中").replace("{count}", String(count))}
        </Text>
      </View>
    );
  }

  return (
    <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-subtle px-2 py-0.5">
      <View className="size-1.5 shrink-0 rounded-full bg-foreground-tertiary" />
      <Text textRole="micro" className="font-t3-semibold text-foreground-muted">
        {t("{count} waiting", "{count} 等待中").replace("{count}", String(count))}
      </Text>
    </View>
  );
}

function SessionOwnerAvatar(props: {
  readonly item: MobileAllBotSessionItem;
  readonly size: number;
}) {
  const { item, size } = props;
  const botRowStatus = item.bot ? resolveBotRowStatus(item.bot) : null;
  const dotClass =
    item.status === "attention"
      ? "bg-amber-500"
      : item.status === "unread"
        ? "bg-emerald-500"
        : item.status === "running"
          ? "bg-adaptive-sky-600-400"
          : item.status === "waiting"
            ? "bg-foreground-tertiary"
            : null;

  return (
    <View className="relative shrink-0">
      {item.bot && botRowStatus ? (
        <BotvisMobileBotAvatar
          avatar={item.bot.avatar}
          botId={item.bot.id}
          size={size}
          state={botRowStatus.characterState}
        />
      ) : item.project ? (
        <View
          style={{ width: size, height: size }}
          className="items-center justify-center rounded-xl border border-border-subtle bg-subtle"
        >
          <ProjectFavicon
            environmentId={item.project.environmentId}
            projectTitle={item.project.title}
            workspaceRoot={item.project.workspaceRoot}
            faviconPath={item.project.faviconPath}
            projectIcon={item.project.projectIcon}
            size={Math.round(size * 0.56)}
          />
        </View>
      ) : (
        <View
          style={{ width: size, height: size }}
          className="items-center justify-center rounded-xl border border-border-subtle bg-subtle"
        >
          <SymbolView
            name={item.sourceKind === "schedule" ? "calendar.badge.clock" : "folder"}
            size={Math.round(size * 0.5)}
            tintColorClassName="accent-icon"
          />
        </View>
      )}
      {dotClass ? (
        <View
          pointerEvents="none"
          className="absolute -top-0.5 -right-0.5 items-center justify-center rounded-full border-2 border-screen bg-screen"
        >
          <View className={cn("size-2 rounded-full", dotClass)} />
        </View>
      ) : null}
    </View>
  );
}

/** Compact inline row matching PC `RecentSessionsPanel` (active unread & processing items only). */
function RecentSessionCompactRow(props: {
  readonly item: MobileAllBotSessionItem;
  readonly busy: boolean;
  readonly isLast: boolean;
  readonly onPress: () => void;
}) {
  const { item, busy, isLast } = props;
  const pressScale = useSpringPressScale(MOBILE_PRESS_SCALE.row, busy);
  const title = item.title.trim() || item.ownerName;
  const showSubtitle = title !== item.ownerName.trim();

  return (
    <Animated.View style={pressScale.animatedStyle}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={showSubtitle ? `${title}, ${item.ownerName}` : title}
        accessibilityState={{ disabled: busy }}
        disabled={busy}
        onPressIn={pressScale.onPressIn}
        onPressOut={pressScale.onPressOut}
        onPress={props.onPress}
        className={cn(
          "flex-row items-center gap-2.5 border-b border-border-subtle px-3.5 py-2.5 active:bg-subtle/75",
          isLast && "border-b-0",
          busy && "opacity-60",
        )}
      >
        <SessionOwnerAvatar item={item} size={32} />
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-center justify-between gap-2">
            <Text
              textRole="footnote"
              numberOfLines={1}
              className="min-w-0 flex-1 font-t3-medium text-foreground"
            >
              {title}
            </Text>
            <SessionStatusPill status={item.status} />
          </View>
          {showSubtitle ? (
            <Text textRole="micro" numberOfLines={1} className="text-foreground-muted">
              {item.ownerName}
            </Text>
          ) : null}
        </View>
      </Pressable>
    </Animated.View>
  );
}

/** Detailed history row matching PC `BotAllSessionsDialog`'s `SessionRow`. */
function HistorySessionRow(props: {
  readonly item: MobileAllBotSessionItem;
  readonly locale: "zh" | "en";
  readonly busy: boolean;
  readonly onPress: () => void;
}) {
  const t = useBotvisMobileText();
  const { item, locale, busy } = props;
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
          ? t("Project thread · Tap to open", "项目会话 · 点击查看详情")
          : item.sourceKind === "schedule"
            ? t("Scheduled task run · Tap to inspect", "定时任务执行记录 · 点击查看详情")
            : t("No recent reply yet", "暂无最近回复");

  const createdLabel = formatSessionCreatedLabel(item.createdAt, locale);
  const replyTimeLabel = formatRelativeTime(item.latestReplyAt ?? item.lastActivityAt, locale);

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
          "flex-row items-start gap-3 rounded-2xl border px-3.5 py-3 active:opacity-80",
          item.status === "unread"
            ? "border-emerald-500/30 bg-adaptive-emerald-500-a12-a16"
            : item.status === "attention"
              ? "border-amber-500/35 bg-adaptive-amber-500-a12-a16"
              : item.status === "running"
                ? "border-sky-500/30 bg-adaptive-sky-500-a12-a16"
                : "border-border-subtle bg-card",
          busy && "opacity-60",
        )}
      >
        <View className="mt-0.5">
          <SessionOwnerAvatar item={item} size={34} />
        </View>

        <View className="min-w-0 flex-1 gap-1">
          <View className="flex-row items-center justify-between gap-2">
            <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
              <Text
                textRole="footnote"
                numberOfLines={1}
                className={cn(
                  "shrink font-t3-semibold text-foreground",
                  showSeparateTitle && "max-w-[58%]",
                )}
              >
                {item.ownerName}
              </Text>
              {showSeparateTitle ? (
                <Text
                  textRole="footnote"
                  numberOfLines={1}
                  className="min-w-0 flex-1 text-foreground-secondary"
                >
                  · {item.title}
                </Text>
              ) : null}
            </View>
            <SessionStatusPill status={item.status} />
          </View>

          <Text
            textRole="footnote"
            numberOfLines={2}
            className={cn(
              "text-[13px] leading-snug",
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

          <View className="flex-row flex-wrap items-center gap-x-2.5 gap-y-0.5">
            {createdLabel ? (
              <Text textRole="micro" className="text-foreground-tertiary">
                {t("Created {time}", "创建于 {time}").replace("{time}", createdLabel)}
              </Text>
            ) : null}
            {replyTimeLabel ? (
              <Text textRole="micro" className="text-foreground-tertiary">
                {t("Latest activity {time}", "最近动态 {time}").replace("{time}", replyTimeLabel)}
              </Text>
            ) : null}
            {item.sourceKind === "project" ? (
              <View className="rounded bg-subtle px-1.5 py-0.5">
                <Text textRole="micro" className="font-t3-medium text-foreground-muted">
                  {t("Project", "项目")}
                </Text>
              </View>
            ) : item.isScheduled || item.sourceKind === "schedule" ? (
              <View className="rounded bg-subtle px-1.5 py-0.5">
                <Text textRole="micro" className="font-t3-medium text-foreground-muted">
                  {t("Scheduled", "定时")}
                </Text>
              </View>
            ) : null}
          </View>
        </View>
      </Pressable>
    </Animated.View>
  );
}

/** Inline disclosure matching PC `RecentSessions` (active rows inline, read history in sheet). */
export function RecentSessionsCard(props: {
  readonly model: MobileAllBotSessionsModel;
  readonly expanded: boolean;
  readonly openingSessionId: string | null;
  readonly onToggleExpanded: () => void;
  readonly onMarkAllRead?: (() => void) | undefined;
  readonly onOpenHistory: () => void;
  readonly onSelectSession: (item: MobileAllBotSessionItem) => void;
}) {
  const t = useBotvisMobileText();
  const { model, expanded, openingSessionId, onMarkAllRead } = props;
  const activeRows = useMemo(() => resolveMobileRecentSessionRows(model), [model]);
  const showMarkAllRead = model.unreadOnlyCount > 0 && Boolean(onMarkAllRead);
  const unreadBadgeText = model.unreadOnlyCount > 99 ? "99+" : String(model.unreadOnlyCount);
  const headerStatus = resolveMobileRecentSessionsHeaderStatus(model, showMarkAllRead);

  return (
    <View className="mx-3.5 mb-3 overflow-hidden rounded-[18px] border border-border-subtle bg-card">
      <View className="min-h-[46px] flex-row items-center gap-1.5 px-3 py-2">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          hitSlop={6}
          onPress={() => {
            void Haptics.selectionAsync().catch(() => {});
            props.onToggleExpanded();
          }}
          className="flex-row items-center gap-2 py-0.5 active:opacity-75"
        >
          <SymbolView
            name="bubble.left.and.bubble.right"
            size={16}
            tintColorClassName="accent-icon-muted"
          />
          <Text textRole="footnote" className="font-t3-semibold text-foreground">
            {t("Recent Sessions", "最近会话")}
          </Text>
        </Pressable>

        {showMarkAllRead && onMarkAllRead ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(
              "Mark {count} unread sessions as read",
              "一键已读（{count} 条未读）",
            ).replace("{count}", String(model.unreadOnlyCount))}
            hitSlop={6}
            onPress={() => {
              void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
                () => {},
              );
              onMarkAllRead();
            }}
            className="relative ml-0.5 size-7 items-center justify-center rounded-lg bg-subtle/70 active:opacity-70"
          >
            <SymbolView name="checkmark.circle" size={15} tintColorClassName="accent-icon-muted" />
            <View
              pointerEvents="none"
              className="absolute -top-1 -right-1 min-w-[16px] items-center justify-center rounded-full bg-emerald-600 px-1 py-[1px]"
            >
              <Text
                allowFontScaling={false}
                className="font-t3-bold text-[9px] leading-tight text-white"
              >
                {unreadBadgeText}
              </Text>
            </View>
          </Pressable>
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("View session history", "查看会话历史")}
          hitSlop={6}
          onPress={() => {
            void Haptics.selectionAsync().catch(() => {});
            props.onOpenHistory();
          }}
          className="ml-0.5 size-7 items-center justify-center rounded-lg bg-subtle/70 active:opacity-70"
        >
          <SymbolView name="clock" size={14} tintColorClassName="accent-icon-muted" />
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            expanded
              ? t("Collapse Recent Sessions", "收起最近会话")
              : t("Expand Recent Sessions", "展开最近会话")
          }
          accessibilityState={{ expanded }}
          hitSlop={6}
          onPress={() => {
            void Haptics.selectionAsync().catch(() => {});
            props.onToggleExpanded();
          }}
          className="ml-auto flex-1 flex-row items-center justify-end gap-2 py-0.5 active:opacity-75"
        >
          <HeaderStatusPill status={headerStatus} />
          <SymbolView
            name={expanded ? "chevron.up" : "chevron.down"}
            size={12}
            tintColorClassName="accent-icon-muted"
          />
        </Pressable>
      </View>

      {expanded ? (
        <View className="border-t border-border-subtle bg-screen">
          {activeRows.length === 0 ? (
            <View className="items-center gap-1.5 px-4 py-4">
              <Text textRole="caption" className="text-foreground-muted">
                {t("No active sessions", "暂无活跃会话")}
              </Text>
              <Pressable
                accessibilityRole="button"
                hitSlop={6}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  props.onOpenHistory();
                }}
                className="flex-row items-center gap-1 rounded-lg px-2.5 py-1 active:bg-subtle"
              >
                <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
                  {t("View session history", "查看会话历史")}
                </Text>
                <SymbolView
                  name="arrow.up.right"
                  size={11}
                  tintColorClassName="accent-icon-muted"
                />
              </Pressable>
            </View>
          ) : (
            activeRows.map((item, idx) => (
              <RecentSessionCompactRow
                key={item.id}
                item={item}
                busy={openingSessionId === item.id}
                isLast={idx === activeRows.length - 1}
                onPress={() => props.onSelectSession(item)}
              />
            ))
          )}
        </View>
      ) : null}
    </View>
  );
}

function HistorySectionGroup(props: {
  readonly title: string;
  readonly count: number;
  readonly hint?: string | undefined;
  readonly dotClassName: string;
  readonly items: ReadonlyArray<MobileAllBotSessionItem>;
  readonly locale: "zh" | "en";
  readonly openingSessionId: string | null;
  readonly onSelectSession: (item: MobileAllBotSessionItem) => void;
}) {
  if (props.items.length === 0) return null;
  return (
    <View className="gap-2">
      <View className="flex-row items-center justify-between gap-2 px-1">
        <View className="flex-row items-center gap-1.5">
          <View className={cn("size-1.5 rounded-full", props.dotClassName)} />
          <Text textRole="caption" className="font-t3-semibold text-foreground-muted">
            {props.title}
          </Text>
          <Text textRole="micro" className="text-foreground-tertiary">
            {props.count}
          </Text>
        </View>
        {props.hint ? (
          <Text textRole="micro" className="text-foreground-tertiary">
            {props.hint}
          </Text>
        ) : null}
      </View>
      <View className="gap-2">
        {props.items.map((item) => (
          <HistorySessionRow
            key={item.id}
            item={item}
            locale={props.locale}
            busy={props.openingSessionId === item.id}
            onPress={() => props.onSelectSession(item)}
          />
        ))}
      </View>
    </View>
  );
}

/**
 * Mobile parity with PC `BotAllSessionsDialog`:
 * Source filter pills (All / Bots / Projects / Scheduled) + 3 grouped sections
 * (Unread & Needs Action, Processing, Recently Read up to 7) + Mark all read & View More footer.
 */
export function RecentSessionsHistorySheet(props: {
  readonly visible: boolean;
  readonly model: MobileAllBotSessionsModel;
  readonly locale: "zh" | "en";
  readonly openingSessionId: string | null;
  readonly onClose: () => void;
  readonly onSelectSession: (item: MobileAllBotSessionItem) => void;
  readonly onMarkAllRead?: (() => void) | undefined;
  readonly onViewMore: () => void;
}) {
  const t = useBotvisMobileText();
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const { visible, model, locale, openingSessionId, onClose, onMarkAllRead, onViewMore } = props;

  const handleClose = () => {
    setSourceFilter("all");
    onClose();
  };

  const visibleUnread = useMemo(
    () =>
      sourceFilter === "all"
        ? model.unreadItems
        : model.unreadItems.filter((item) => item.sourceKind === sourceFilter),
    [model.unreadItems, sourceFilter],
  );
  const visibleProcessing = useMemo(
    () =>
      sourceFilter === "all"
        ? model.processingItems
        : model.processingItems.filter((item) => item.sourceKind === sourceFilter),
    [model.processingItems, sourceFilter],
  );
  const visibleRead = useMemo(
    () =>
      sourceFilter === "all"
        ? model.readItems
        : model.recentReadItems
            .filter((item) => item.sourceKind === sourceFilter)
            .slice(0, MOBILE_ALL_SESSIONS_READ_LIMIT),
    [model.readItems, model.recentReadItems, sourceFilter],
  );

  const activeSourceTypesCount =
    (model.sourceCounts.bot > 0 ? 1 : 0) +
    (model.sourceCounts.project > 0 ? 1 : 0) +
    (model.sourceCounts.schedule > 0 ? 1 : 0);

  const hasAttention = visibleUnread.some((item) => item.status === "attention");
  const totalVisible = visibleUnread.length + visibleProcessing.length + visibleRead.length;

  const filterTabs = (
    [
      { id: "all", label: t("All", "全部"), count: model.items.length },
      { id: "bot", label: t("AI Apps", "AI 应用"), count: model.sourceCounts.bot },
      { id: "project", label: t("Projects", "项目"), count: model.sourceCounts.project },
      { id: "schedule", label: t("Scheduled", "定时任务"), count: model.sourceCounts.schedule },
    ] as const
  ).filter((tab) => tab.id === "all" || tab.count > 0);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={handleClose}
    >
      <SafeAreaProvider style={{ flex: 1 }}>
        <View className="flex-1 justify-end bg-backdrop">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Close Recent Sessions", "关闭最近会话")}
            className="flex-1"
            onPress={handleClose}
          />
          <View className="max-h-[84%] overflow-hidden rounded-t-[26px] border-t border-border bg-screen">
            <SafeAreaView edges={["bottom", "left", "right"]}>
              {/* Header */}
              <View className="border-b border-border-subtle px-4 pt-3.5 pb-3">
                <View className="flex-row items-center justify-between gap-2">
                  <View className="flex-row items-center gap-2">
                    <SymbolView
                      name="bubble.left.and.bubble.right"
                      size={17}
                      tintColorClassName="accent-icon"
                    />
                    <Text textRole="headline" className="font-t3-bold text-foreground">
                      {t("Recent Sessions", "最近会话")}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("Close", "关闭")}
                    hitSlop={8}
                    onPress={handleClose}
                    className="size-8 items-center justify-center rounded-full bg-subtle active:opacity-70"
                  >
                    <SymbolView name="xmark" size={13} tintColorClassName="accent-icon-muted" />
                  </Pressable>
                </View>

                <Text textRole="caption" className="mt-1 text-foreground-muted">
                  {t(
                    "Unified recent sessions across Bots, projects, and scheduled tasks: unread first, processing next, then up to 7 recently read.",
                    "汇总 Bot、项目与定时任务的待处理、未读和进行中会话，以及最近 7 条已读会话。",
                  )}
                </Text>

                {activeSourceTypesCount > 1 ? (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    className="mt-2.5"
                    contentContainerClassName="flex-row items-center gap-1.5"
                  >
                    {filterTabs.map((tab) => {
                      const selected = sourceFilter === tab.id;
                      return (
                        <Pressable
                          key={tab.id}
                          accessibilityRole="tab"
                          accessibilityState={{ selected }}
                          onPress={() => {
                            void Haptics.selectionAsync().catch(() => {});
                            setSourceFilter(tab.id);
                          }}
                          className={cn(
                            "flex-row items-center gap-1 rounded-full px-3 py-1.5 active:opacity-75",
                            selected ? "bg-foreground" : "bg-subtle",
                          )}
                        >
                          <Text
                            textRole="caption"
                            className={cn(
                              "font-t3-medium",
                              selected ? "text-screen" : "text-foreground-muted",
                            )}
                          >
                            {tab.label}
                          </Text>
                          <Text
                            textRole="micro"
                            className={cn(selected ? "text-screen/80" : "text-foreground-tertiary")}
                          >
                            {tab.count}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                ) : null}
              </View>

              {/* Grouped Sessions List */}
              <ScrollView
                showsVerticalScrollIndicator={false}
                style={{ maxHeight: 460 }}
                contentContainerClassName="gap-4 px-4 py-3.5"
              >
                {totalVisible === 0 ? (
                  <View className="items-center py-12">
                    <Text textRole="footnote" className="text-foreground-muted">
                      {t("No recent sessions right now.", "当前暂无正在对话或执行中的会话。")}
                    </Text>
                  </View>
                ) : (
                  <>
                    <HistorySectionGroup
                      title={
                        hasAttention
                          ? t("Unread & Needs Action", "待处理与未读")
                          : t("Completed · Unread", "已处理未读")
                      }
                      count={visibleUnread.length}
                      dotClassName={hasAttention ? "bg-amber-500" : "bg-emerald-500"}
                      items={visibleUnread}
                      locale={locale}
                      openingSessionId={openingSessionId}
                      onSelectSession={(item) => {
                        handleClose();
                        props.onSelectSession(item);
                      }}
                    />

                    <HistorySectionGroup
                      title={t("Processing", "处理中")}
                      count={visibleProcessing.length}
                      dotClassName="bg-adaptive-sky-600-400"
                      items={visibleProcessing}
                      locale={locale}
                      openingSessionId={openingSessionId}
                      onSelectSession={(item) => {
                        handleClose();
                        props.onSelectSession(item);
                      }}
                    />

                    <HistorySectionGroup
                      title={t("Recently Read", "最近已读")}
                      count={visibleRead.length}
                      hint={
                        sourceFilter === "all" && model.hiddenReadCount > 0
                          ? t(
                              "Up to {limit} · {hidden} older hidden",
                              "最多 {limit} 条 · 已隐藏 {hidden} 条",
                            )
                              .replace("{limit}", String(MOBILE_ALL_SESSIONS_READ_LIMIT))
                              .replace("{hidden}", String(model.hiddenReadCount))
                          : undefined
                      }
                      dotClassName="bg-foreground-tertiary"
                      items={visibleRead}
                      locale={locale}
                      openingSessionId={openingSessionId}
                      onSelectSession={(item) => {
                        handleClose();
                        props.onSelectSession(item);
                      }}
                    />
                  </>
                )}
              </ScrollView>

              {/* Footer Actions */}
              <View className="flex-row items-center justify-between gap-2 border-t border-border-subtle px-4 py-3">
                <Text
                  textRole="micro"
                  numberOfLines={2}
                  className="min-w-0 flex-1 text-foreground-muted"
                >
                  {model.hiddenReadCount > 0
                    ? t(
                        "{count} older read sessions hidden by default",
                        "其余 {count} 条较早的已读会话已默认隐藏",
                      ).replace("{count}", String(model.hiddenReadCount))
                    : t("Tap any session to open.", "点击任意会话即可直接跳转查看。")}
                </Text>
                <View className="shrink-0 flex-row items-center gap-2">
                  {model.unreadOnlyCount > 0 && onMarkAllRead ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        void Haptics.notificationAsync(
                          Haptics.NotificationFeedbackType.Success,
                        ).catch(() => {});
                        onMarkAllRead();
                      }}
                      className="flex-row items-center gap-1 rounded-xl bg-subtle px-3 py-2 active:opacity-75"
                    >
                      <SymbolView
                        name="checkmark.circle"
                        size={14}
                        tintColorClassName="accent-icon"
                      />
                      <Text textRole="caption" className="font-t3-semibold text-foreground">
                        {t("Mark all read", "一键已读")}
                      </Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      handleClose();
                      onViewMore();
                    }}
                    className="flex-row items-center gap-1 rounded-xl border border-border-subtle bg-card px-3 py-2 active:opacity-75"
                  >
                    <Text textRole="caption" className="font-t3-semibold text-foreground">
                      {t("View More", "查看更多")}
                    </Text>
                    <SymbolView
                      name="arrow.up.right"
                      size={12}
                      tintColorClassName="accent-icon-muted"
                    />
                  </Pressable>
                </View>
              </View>
            </SafeAreaView>
          </View>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}
