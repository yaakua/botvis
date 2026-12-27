import { isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import type { QuickSwitchSessionTone } from "@t3tools/client-runtime/state/session-quick-switch";
import * as Haptics from "expo-haptics";
import { Pressable, ScrollView, View } from "react-native";

import { BreathingStatusDot } from "../../components/BreathingStatusDot";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { StatusPill } from "../../components/StatusPill";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { cn } from "../../lib/cn";
import { resolveBotRowStatus } from "./botsList.logic";
import { BotvisMobileBotAvatar } from "./BotvisMobileBotAvatar";
import { formatRelativeTime, useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import type { MobileQuickSwitchItem, MobileQuickSwitchModel } from "./useMobileSessionQuickSwitch";

function tonePillProps(
  tone: QuickSwitchSessionTone,
  t: (en: string, zh: string) => string,
): {
  readonly label: string;
  readonly pillClassName: string;
  readonly textClassName: string;
  readonly dotClassName?: string;
  readonly breathing?: boolean;
} {
  switch (tone) {
    case "pending_approval":
      return {
        label: t("Needs action", "待处理"),
        pillClassName: "bg-adaptive-amber-500-a12-a16",
        textClassName: "text-adaptive-amber-700-300",
        dotClassName: "bg-adaptive-amber-700-400",
      };
    case "unread":
      return {
        label: t("Unread", "未读"),
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
        dotClassName: "bg-adaptive-emerald-600-400",
      };
    case "running":
      return {
        label: t("Running", "处理中"),
        pillClassName: "bg-adaptive-sky-500-a12-a16",
        textClassName: "text-adaptive-sky-700-300",
        dotClassName: "bg-adaptive-sky-600-400",
        breathing: true,
      };
    default:
      return {
        label: t("Read", "已读"),
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-muted",
      };
  }
}

function QuickSwitchOwnerAvatar(props: { readonly item: MobileQuickSwitchItem }) {
  const { item } = props;
  const dotClass =
    item.entry.tone === "pending_approval"
      ? "bg-amber-500"
      : item.entry.tone === "unread"
        ? "bg-emerald-500"
        : item.entry.tone === "running"
          ? "bg-adaptive-sky-600-400"
          : null;

  return (
    <View className="relative shrink-0">
      {item.bot ? (
        <BotvisMobileBotAvatar
          avatar={item.bot.avatar}
          botId={item.bot.id}
          size={30}
          state={resolveBotRowStatus(item.bot).characterState}
          storeApp={isStoreInstalledAiApp(item.bot)}
          storeBadgeBorderClassName="border-card"
        />
      ) : item.project ? (
        <View className="size-[30px] items-center justify-center rounded-xl border border-border-subtle bg-subtle">
          <ProjectFavicon
            environmentId={item.project.environmentId}
            projectTitle={item.project.title}
            workspaceRoot={item.project.workspaceRoot}
            faviconPath={item.project.faviconPath}
            projectIcon={item.project.projectIcon}
            size={17}
          />
        </View>
      ) : (
        <View className="size-[30px] items-center justify-center rounded-xl border border-border-subtle bg-subtle">
          <SymbolView
            name={item.entry.sourceKind === "bot" ? "bubble.left.and.bubble.right" : "folder"}
            size={15}
            tintColorClassName="accent-icon"
          />
        </View>
      )}
      {dotClass ? (
        <View
          pointerEvents="none"
          className="absolute -top-0.5 -right-0.5 items-center justify-center rounded-full border-2 border-card bg-card"
        >
          {item.entry.tone === "running" ? (
            <BreathingStatusDot size={8} dotClassName={dotClass} />
          ) : (
            <View className={cn("size-2 rounded-full", dotClass)} />
          )}
        </View>
      ) : null}
    </View>
  );
}

function QuickSwitchGroup(props: {
  readonly title: string;
  readonly count: number;
  readonly dotClassName?: string;
  readonly items: ReadonlyArray<MobileQuickSwitchItem>;
  readonly currentThreadKey: string | null;
  readonly locale: "zh" | "en";
  readonly onSelectItem: (item: MobileQuickSwitchItem) => void;
}) {
  const t = useBotvisMobileText();
  if (props.items.length === 0) return null;

  return (
    <View className="mb-3 gap-1.5">
      <View className="flex-row items-center gap-1.5 px-1">
        {props.dotClassName ? (
          <View className={cn("size-1.5 rounded-full", props.dotClassName)} />
        ) : null}
        <Text textRole="caption" className="font-t3-semibold text-foreground-muted">
          {props.title}
        </Text>
        <Text textRole="micro" className="tabular-nums text-foreground-tertiary">
          {props.count}
        </Text>
      </View>

      {props.items.map((item) => {
        const isCurrent = item.entry.key === props.currentThreadKey;
        const toneProps = tonePillProps(item.entry.tone, t);
        const showSubtitle = item.title !== item.ownerName;

        return (
          <Pressable
            key={item.entry.key}
            accessibilityRole="button"
            accessibilityLabel={`${item.ownerName}, ${item.title}`}
            accessibilityState={{ selected: isCurrent }}
            onPress={() => {
              void Haptics.selectionAsync().catch(() => {});
              props.onSelectItem(item);
            }}
            className={cn(
              "flex-row items-center gap-2.5 rounded-[15px] border px-3 py-2.5 active:opacity-75",
              isCurrent ? "border-primary bg-primary/10" : "border-border-subtle bg-card",
            )}
          >
            <QuickSwitchOwnerAvatar item={item} />
            <View className="min-w-0 flex-1 gap-0.5">
              <View className="flex-row items-center justify-between gap-2">
                <Text
                  textRole="footnote"
                  numberOfLines={1}
                  className={cn(
                    "min-w-0 flex-1",
                    isCurrent
                      ? "font-t3-bold text-primary-text"
                      : item.entry.tone === "unread" || item.entry.tone === "pending_approval"
                        ? "font-t3-semibold text-foreground"
                        : "font-t3-medium text-foreground",
                  )}
                >
                  {item.title}
                </Text>
                {isCurrent ? (
                  <StatusPill
                    size="compact"
                    label={t("Current", "当前")}
                    pillClassName="bg-primary"
                    textClassName="text-primary-foreground"
                  />
                ) : (
                  <StatusPill size="compact" {...toneProps} />
                )}
              </View>
              <View className="flex-row items-center justify-between gap-2">
                <Text
                  textRole="micro"
                  numberOfLines={1}
                  className="min-w-0 flex-1 text-foreground-muted"
                >
                  {showSubtitle
                    ? item.ownerName
                    : item.entry.sourceKind === "bot"
                      ? t("Bot", "Bot")
                      : t("Project", "项目")}
                </Text>
                <Text textRole="micro" className="shrink-0 tabular-nums text-foreground-tertiary">
                  {formatRelativeTime(item.updatedAtIso, props.locale)}
                </Text>
              </View>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

export function GlobalActiveSessionsList(props: {
  readonly model: MobileQuickSwitchModel;
  readonly currentThreadKey: string | null;
  readonly onSelectItem: (item: MobileQuickSwitchItem) => void;
}) {
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const { model, currentThreadKey, onSelectItem } = props;

  if (model.allItems.length === 0) {
    return (
      <View className="flex-1 justify-center px-4 py-8">
        <EmptyState
          title={t("No active sessions", "暂无活跃会话")}
          detail={t(
            "Unread, pending, running, and recent sessions across all Bots and projects will appear here.",
            "所有 Bot 与项目的待处理、未读、处理中及最近会话都会汇总在这里。",
          )}
        />
      </View>
    );
  }

  return (
    <ScrollView
      className="flex-1"
      showsVerticalScrollIndicator={false}
      contentContainerStyle={{ paddingHorizontal: 12, paddingTop: 10, paddingBottom: 18 }}
    >
      <QuickSwitchGroup
        title={t("Needs Action", "待处理")}
        count={model.pendingApprovalItems.length}
        dotClassName="bg-amber-500"
        items={model.pendingApprovalItems}
        currentThreadKey={currentThreadKey}
        locale={locale}
        onSelectItem={onSelectItem}
      />
      <QuickSwitchGroup
        title={t("Unread", "未读")}
        count={model.unreadItems.length}
        dotClassName="bg-emerald-500"
        items={model.unreadItems}
        currentThreadKey={currentThreadKey}
        locale={locale}
        onSelectItem={onSelectItem}
      />
      <QuickSwitchGroup
        title={t("Processing", "处理中")}
        count={model.runningItems.length}
        dotClassName="bg-adaptive-sky-600-400"
        items={model.runningItems}
        currentThreadKey={currentThreadKey}
        locale={locale}
        onSelectItem={onSelectItem}
      />
      <QuickSwitchGroup
        title={t("Recently Read", "最近已读")}
        count={model.recentReadItems.length}
        items={model.recentReadItems}
        currentThreadKey={currentThreadKey}
        locale={locale}
        onSelectItem={onSelectItem}
      />
    </ScrollView>
  );
}
